import { randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { requireAuth } from '../auth.js';
import { now } from '../clock.js';
import { config } from '../config.js';
import { transaction } from '../db/pool.js';
import { sendExcel, sheet } from '../excel.js';
import { HttpError } from '../errors.js';
import { fileBody } from '../files.js';
import { recordChanges, snapshot } from '../history.js';
import { addDays } from '../timeclock/compute.js';
import { guessMapping, readTable, show, toPunches } from '../timeclock/files.js';
import { agentProgram } from '../timeclock/program.js';
import { ingest, loadShifts, loadTimeclock, normalizePin, recompute, setClockId, settingsSchema } from '../timeclock/service.js';
import { syncDevice } from '../timeclock/sync.js';
import { explain, readDevice } from '../timeclock/zk.js';
import { isoDate, optionalText, uuid } from '../validation.js';
import { keyHash } from './clock.js';

/** Types d'appareils et connexions possibles pour chacun, la plus sûre d'abord. */
export const MODELS = {
  zk_reseau: ['agent', 'direct', 'fichier'],
  zk_adms: ['push', 'agent', 'direct', 'fichier'],
  zk_visage: ['push', 'agent', 'direct', 'fichier'],
  zk_ancien: ['agent', 'direct', 'fichier'],
  zk_usb: ['fichier'],
  zk_logiciel: ['fichier', 'api'],
  autre: ['fichier', 'api'],
} as const;
type Model = keyof typeof MODELS;

const integer = (min: number, max: number, message: string) => z.coerce.number(message).int(message).min(min, message).max(max, message);
const deviceSchema = z.object({
  name: z.string().trim().min(2, 'Nom de l’appareil requis.').max(60),
  model: z.enum(Object.keys(MODELS) as [Model, ...Model[]], 'Type d’appareil invalide.'),
  connection: z.enum(['push', 'agent', 'direct', 'api', 'fichier'], 'Mode de connexion invalide.'),
  isActive: z.boolean().default(true),
  host: optionalText.refine((v) => !v || isIP(v) > 0 || /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(v), 'Adresse de la pointeuse invalide.'),
  port: integer(1, 65535, 'Port invalide.').default(4370),
  protocol: z.enum(['tcp', 'udp'], 'Protocole invalide.').default('tcp'),
  // Vide : le mot de passe enregistré ne change pas.
  commKey: z.union([z.literal(''), integer(0, 2_147_483_647, 'Comm Key invalide : des chiffres seulement.')]).nullish()
    .transform((v) => (v === '' || v == null ? null : v)),
  syncMinutes: integer(1, 1440, 'Fréquence invalide.').default(10),
  serial: optionalText,
  allowedIp: optionalText.refine((v) => !v || isIP(v) > 0, 'Adresse Internet autorisée invalide.'),
}).superRefine((d, ctx) => {
  const refuse = (message: string) => ctx.addIssue({ code: 'custom', message });
  if (!(MODELS[d.model] as readonly string[]).includes(d.connection)) refuse('Ce type d’appareil ne permet pas ce mode de connexion.');
  if ((d.connection === 'agent' || d.connection === 'direct') && !d.host) refuse('Adresse IP de la pointeuse requise.');
  if (d.connection === 'push' && !d.serial) refuse('Numéro de série de la pointeuse requis.');
});

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Heure invalide.');
const shiftSchema = z.object({
  name: z.string().trim().min(2, 'Nom de l’horaire requis.').max(60),
  start: time, end: time,
  breakMinutes: integer(0, 240, 'Pause invalide.'), lateMinutes: integer(0, 240, 'Tolérance invalide.'),
  days: z.array(integer(1, 7, 'Jour invalide.')).min(1, 'Choisissez au moins un jour travaillé.').max(7).transform((d) => [...new Set(d)].sort()),
  isDefault: z.boolean().default(false),
});

/** Adresse du réseau local, que le serveur hébergé sur Internet ne peut pas joindre. */
const isPrivate = (host: string) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.|169\.254\.)/.test(host) || host === 'localhost';

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).sort().join(' ');

export function timeclockRouter(pool: pg.Pool): Router {
  const router = Router();
  router.use(requireAuth(pool, 'admin_rh'));

  router.get('/', async (_req, res) => {
    const [settings, shifts, devices] = await Promise.all([
      loadTimeclock(pool), loadShifts(pool),
      pool.query(
        `SELECT id, name, model, connection, is_active AS "isActive", host, port, protocol, comm_key <> 0 AS "hasCommKey",
                sync_minutes AS "syncMinutes", serial, allowed_ip AS "allowedIp", last_ip AS "lastIp", key_hash IS NOT NULL AS "hasKey",
                extract(epoch FROM now() - last_seen_at)::int AS "seenSecondsAgo", last_error AS "lastError",
                to_char(last_punch_at, 'YYYY-MM-DD HH24:MI') AS "lastPunchAt"
           FROM clock_devices ORDER BY name`,
      ),
    ]);
    res.json({ settings, shifts, devices: devices.rows, models: MODELS, hosted: config.onRender,
      // Adresse à saisir dans la pointeuse ; connue seulement chez l'hébergeur.
      pushHost: process.env.RENDER_EXTERNAL_HOSTNAME ?? null });
  });

  router.put('/settings', async (req, res) => {
    const data = settingsSchema.parse(req.body);
    await pool.query('INSERT INTO timeclock_settings (data) VALUES ($1) ON CONFLICT (id) DO UPDATE SET data = excluded.data', [JSON.stringify(data)]);
    await recompute(pool, { from: data.since, to: now().day });
    res.status(204).end();
  });

  /** Refait le calcul d'une période, par exemple après avoir changé un horaire. */
  router.post('/recompute', async (req, res) => {
    const { from } = z.object({ from: isoDate }).parse(req.body);
    await recompute(pool, { from, to: now().day });
    res.status(204).end();
  });

  // --- Appareils ---
  const columns = (d: z.infer<typeof deviceSchema>) => [
    d.name, d.model, d.connection, d.isActive, d.host, d.port, d.protocol, d.syncMinutes, d.serial, d.allowedIp, d.commKey,
  ];
  const duplicate = (error: unknown) => ((error as { code?: string }).code === '23505'
    ? new HttpError(409, 'Un appareil porte déjà ce numéro de série.') : error);

  router.post('/devices', async (req, res) => {
    const { rows } = await pool.query(
      `INSERT INTO clock_devices (name, model, connection, is_active, host, port, protocol, sync_minutes, serial, allowed_ip, comm_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, coalesce($11, 0)) RETURNING id`,
      columns(deviceSchema.parse(req.body)),
    ).catch((error) => { throw duplicate(error); });
    res.status(201).json(rows[0]);
  });

  router.put('/devices/:id', async (req, res) => {
    // Changer d'appareil ou d'adresse impose de tout relire ; changer de mode retire la clé.
    const { rowCount } = await pool.query(
      `UPDATE clock_devices SET name = $1, model = $2, connection = $3, is_active = $4, host = $5, port = $6, protocol = $7,
              sync_minutes = $8, serial = $9, allowed_ip = $10, comm_key = coalesce($11, comm_key), last_error = NULL,
              key_hash = CASE WHEN connection = $3 THEN key_hash END,
              push_stamp = CASE WHEN serial IS NOT DISTINCT FROM $9 THEN push_stamp END,
              last_punch_at = CASE WHEN host IS NOT DISTINCT FROM $5 AND connection = $3 THEN last_punch_at END
        WHERE id = $12`,
      [...columns(deviceSchema.parse(req.body)), uuid.parse(req.params.id)],
    ).catch((error) => { throw duplicate(error); });
    if (!rowCount) throw new HttpError(404, 'Appareil introuvable.');
    res.status(204).end();
  });

  /** Les pointages déjà reçus sont gardés. */
  router.delete('/devices/:id', async (req, res) => {
    const { rowCount } = await pool.query('DELETE FROM clock_devices WHERE id = $1', [uuid.parse(req.params.id)]);
    if (!rowCount) throw new HttpError(404, 'Appareil introuvable.');
    res.status(204).end();
  });

  async function direct(id: string) {
    const { rows } = await pool.query(
      `SELECT id, host, port, protocol, comm_key AS "commKey" FROM clock_devices WHERE id = $1 AND connection = 'direct'`, [uuid.parse(id)],
    );
    if (!rows[0]) throw new HttpError(404, 'Appareil introuvable.');
    if (config.onRender && isPrivate(rows[0].host)) {
      throw new HttpError(400, 'L’application est hébergée sur Internet : elle ne peut pas joindre une adresse du réseau local. Choisissez le programme sur un ordinateur ou l’envoi par la pointeuse.');
    }
    return rows[0];
  }

  router.post('/devices/:id/test', async (req, res) => {
    const device = await direct(req.params.id);
    const { serial, time: at } = await readDevice(device, true).catch((error) => { throw new HttpError(502, explain(error)); });
    const { day, time: current } = now();
    // Une pointeuse mal réglée fausse tous les retards.
    const drift = at ? Math.round((Date.parse(`${at}Z`) - Date.parse(`${day}T${current}:00Z`)) / 60_000) : null;
    res.json({ serial, time: at?.replace('T', ' ') ?? null, drift });
  });

  router.post('/devices/:id/sync', async (req, res) => {
    if ((await loadTimeclock(pool)).mode !== 'appareils') throw new HttpError(409, 'Les pointeuses connectées sont désactivées dans les paramètres.');
    const device = await direct(req.params.id);
    res.json(await syncDevice(pool, device));
  });

  /** Nouvelle clé ; la précédente cesse de fonctionner. Seule son empreinte est gardée. */
  async function newKey(id: string, connection: 'agent' | 'api'): Promise<{ key: string; name: string }> {
    const key = `ptg_${randomBytes(32).toString('hex')}`;
    const { rows } = await pool.query(
      'UPDATE clock_devices SET key_hash = $2 WHERE id = $1 AND connection = $3 RETURNING name', [uuid.parse(id), keyHash(key), connection],
    );
    if (!rows[0]) throw new HttpError(404, 'Appareil introuvable.');
    return { key, name: rows[0].name };
  }

  router.post('/devices/:id/key', async (req, res) => {
    res.json({ key: (await newKey(req.params.id, 'api')).key });
  });

  router.post('/devices/:id/program', async (req, res) => {
    const { url } = z.object({ url: z.url({ protocol: /^https?$/, error: 'Adresse de l’application invalide.' }) }).parse(req.body);
    const { key } = await newKey(req.params.id, 'agent');
    res.json({ program: await agentProgram(new URL(url).origin, key) });
  });

  // --- Horaires ---
  async function saveShift(id: string | null, body: unknown): Promise<string> {
    const d = shiftSchema.parse(body);
    return transaction(pool, async (client) => {
      const current = id && (await client.query('SELECT is_default FROM shifts WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (id && !current) throw new HttpError(404, 'Horaire introuvable.');
      if (current?.is_default && !d.isDefault) throw new HttpError(400, 'Choisissez d’abord un autre horaire par défaut.');
      if (d.isDefault) await client.query('UPDATE shifts SET is_default = false WHERE is_default');
      const values = [d.name, d.start, d.end, d.breakMinutes, d.lateMinutes, d.days, d.isDefault];
      const { rows } = id
        ? await client.query(
          `UPDATE shifts SET name = $1, start_time = $2, end_time = $3, break_minutes = $4, late_minutes = $5, days = $6, is_default = $7
            WHERE id = $8 RETURNING id`, [...values, id])
        : await client.query(
          `INSERT INTO shifts (name, start_time, end_time, break_minutes, late_minutes, days, is_default)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`, values);
      return rows[0].id;
    });
  }
  router.post('/shifts', async (req, res) => { res.status(201).json({ id: await saveShift(null, req.body) }); });
  router.put('/shifts/:id', async (req, res) => {
    await saveShift(uuid.parse(req.params.id), req.body);
    res.status(204).end();
  });
  router.delete('/shifts/:id', async (req, res) => {
    const { rowCount } = await pool.query('DELETE FROM shifts WHERE id = $1 AND NOT is_default', [uuid.parse(req.params.id)])
      .catch((error) => {
        if (error.code === '23503') throw new HttpError(409, 'Cet horaire est attribué à des employés : il ne peut pas être supprimé.');
        throw error;
      });
    if (!rowCount) throw new HttpError(409, 'L’horaire par défaut ne peut pas être supprimé.');
    res.status(204).end();
  });

  // --- Employés ---
  router.get('/people', async (_req, res) => {
    const [people, unknown] = await Promise.all([
      pool.query<{ id: string; name: string; matricule: string; clockId: string | null }>(
        `SELECT e.id, e.first_name || ' ' || e.last_name AS name, e.matricule, e.job_title AS "jobTitle", e.is_active AS "isActive",
                e.clock_id AS "clockId",
                (SELECT to_char(max(p.at), 'YYYY-MM-DD HH24:MI') FROM punches p WHERE p.employee_id = e.id AND p.source <> 'application') AS "lastPunch",
                coalesce((SELECT json_agg(json_build_object('startDate', a.start_date, 'shiftId', a.shift_id) ORDER BY a.start_date DESC)
                            FROM shift_assignments a WHERE a.employee_id = e.id), '[]') AS shifts
           FROM employees e WHERE e.is_active OR e.clock_id IS NOT NULL ORDER BY e.last_name, e.first_name`,
      ),
      pool.query<{ pin: string; name: string | null; count: number; last: string | null }>(
        `SELECT pin, u.name, coalesce(p.count, 0) AS count, p.last
           FROM (SELECT pin, count(*)::int AS count, to_char(max(at), 'YYYY-MM-DD HH24:MI') AS last FROM punches
                  WHERE employee_id IS NULL GROUP BY pin) p
           FULL JOIN clock_users u USING (pin)
          WHERE NOT EXISTS (SELECT 1 FROM employees e WHERE e.clock_id = pin)
          ORDER BY coalesce(p.count, 0) DESC, length(pin), pin LIMIT 500`,
      ),
    ]);
    const free = people.rows.filter((p) => !p.clockId);
    res.json({
      people: people.rows,
      // Même nom, dans un ordre ou l'autre, et une seule personne possible : proposé, jamais associé d'office.
      unknown: unknown.rows.map((u) => {
        const same = u.name ? free.filter((p) => fold(p.name) === fold(u.name!)) : [];
        return { ...u, suggestion: same.length === 1 ? same[0]!.id : null };
      }),
    });
  });

  router.put('/people/:id/clock-id', async (req, res) => {
    const id = uuid.parse(req.params.id);
    const data = z.object({
      clockId: z.string().trim().max(40).nullable().transform((v) => normalizePin(v ?? '') || null),
      release: z.boolean().default(false),
    }).parse(req.body);
    await transaction(pool, async (client) => {
      const before = await snapshot(client, id);
      if (!before) throw new HttpError(404, 'Employé introuvable.');
      await setClockId(client, id, data.clockId, data.release);
      await recordChanges(client, req.account!.id, id, before);
    });
    await recompute(pool, { from: '2000-01-01', to: now().day, ids: [id] });
    res.status(204).end();
  });

  router.put('/people/:id/shift', async (req, res) => {
    const id = uuid.parse(req.params.id);
    const { shiftId, startDate } = z.object({ shiftId: uuid, startDate: isoDate }).parse(req.body);
    await pool.query(
      `INSERT INTO shift_assignments (employee_id, start_date, shift_id) VALUES ($1, $2, $3)
       ON CONFLICT (employee_id, start_date) DO UPDATE SET shift_id = excluded.shift_id`,
      [id, startDate, shiftId],
    ).catch((error) => {
      if (error.code === '23503') throw new HttpError(404, 'Employé ou horaire introuvable.');
      throw error;
    });
    await recompute(pool, { from: addDays(startDate, -1), to: now().day, ids: [id] });
    res.status(204).end();
  });

  router.delete('/people/:id/shift/:day', async (req, res) => {
    const [id, day] = [uuid.parse(req.params.id), isoDate.parse(req.params.day)];
    await pool.query('DELETE FROM shift_assignments WHERE employee_id = $1 AND start_date = $2', [id, day]);
    await recompute(pool, { from: addDays(day, -1), to: now().day, ids: [id] });
    res.status(204).end();
  });

  // --- Import de fichier ---
  router.get('/import/template', async (_req, res) => {
    const day = now().day;
    const rows = [
      { pin: '1', day, times: ['08:58', '18:04'] },
      { pin: '2', day, times: ['22:01', '06:03'] },
    ];
    await sendExcel(res, 'modele-pointages.xlsx', [sheet('Pointages', [
      { title: 'Numéro', width: 12, value: (r) => r.pin },
      { title: 'Date', width: 13, kind: 'date', value: (r) => r.day },
      { title: 'Arrivée', width: 10, value: (r) => r.times[0] },
      { title: 'Départ', width: 10, value: (r) => r.times[1] },
    ], rows)]);
  });

  /** Sans `apply=1`, montre seulement ce que le fichier donnerait. */
  router.post('/import', fileBody, async (req, res) => {
    const settings = await loadTimeclock(pool);
    if (settings.mode === 'aucune') throw new HttpError(409, 'Activez d’abord l’import de fichiers dans les paramètres.');
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, 'Fichier vide.');
    const table = await readTable(req.body);
    const index = z.coerce.number().int().min(0).max(table.headers.length - 1);
    const query = z.object({
      pin: index.optional(), date: index.optional(),
      times: z.string().optional().transform((v) => v?.split(',').filter(Boolean).map((i) => index.parse(i))),
      order: z.enum(['auto', 'jma', 'mja']).default('auto'), apply: z.string().optional(),
    }).parse(req.query);
    const guess = guessMapping(table);
    const mapping = { pin: query.pin ?? guess.pin, date: query.date ?? guess.date, times: query.times ?? guess.times, order: query.order };
    const { punches, invalid, invalidRows, order } = toPunches(table, mapping);
    if (query.apply === '1') {
      if (!punches.length) throw new HttpError(400, 'Aucun pointage à importer : vérifiez les colonnes choisies.');
      return void res.json(await ingest(pool, punches, 'fichier'));
    }
    const pins = [...new Set(punches.map((p) => p.pin))];
    const { rows } = await pool.query<{ pin: string }>(
      `SELECT u.pin FROM unnest($1::text[]) AS u(pin)
        WHERE NOT EXISTS (SELECT 1 FROM employees e WHERE e.clock_id = u.pin OR upper(e.matricule) = upper(u.pin)) ORDER BY u.pin`,
      [pins],
    );
    const days = punches.map((p) => p.at.slice(0, 10)).sort();
    res.json({
      headers: table.headers, sample: table.rows.slice(0, 5).map((r) => table.headers.map((_, i) => show(r[i]))),
      mapping: { ...mapping, order: query.order }, detectedOrder: order, rows: table.rows.length,
      punches: punches.length, people: pins.length, unknown: rows.slice(0, 50).map((r) => r.pin), unknownCount: rows.length,
      invalid, invalidRows, from: days[0] ?? null, to: days.at(-1) ?? null,
      beforeSince: days.filter((d) => d < settings.since).length,
    });
  });

  return router;
}
