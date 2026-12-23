import { createHash } from 'node:crypto';
import { Router, type Request } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import { limit } from '../rateLimit.js';
import { ingest, loadTimeclock, punchTime, saveUsers } from '../timeclock/service.js';
import { readSince } from '../timeclock/sync.js';

export const keyHash = (key: string) => createHash('sha256').update(key).digest('hex');

const bodySchema = z.object({
  punches: z.array(z.object({ pin: z.coerce.string().min(1).max(40), at: punchTime })).max(1000, 'Envoyez 1000 pointages au plus à la fois.').optional(),
  users: z.array(z.object({ pin: z.coerce.string().min(1).max(40), name: z.string().max(200) })).max(1000).optional(),
  serial: z.string().max(60).nullish(),
  error: z.string().max(300).optional(),
});

/** Réception des pointages envoyés par le programme du PC ou par un autre logiciel, reconnus à leur clé. */
export function clockRouter(pool: pg.Pool): Router {
  const router = Router();
  router.use(limit(3000, 'Trop de requêtes. Réessayez dans quelques minutes.'));

  async function sender(req: Request) {
    const key = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1] ?? '';
    const { rows } = await pool.query(
      `SELECT id, host, port, protocol, comm_key AS "commKey", sync_minutes AS "syncMinutes", connection FROM clock_devices
        WHERE key_hash = $1 AND is_active AND connection IN ('agent', 'api')`,
      [keyHash(key)],
    );
    if (!rows[0]) throw new HttpError(401, 'Clé refusée : l’appareil a été retiré, désactivé ou sa clé remplacée.');
    if ((await loadTimeclock(pool)).mode !== 'appareils') throw new HttpError(409, 'Les pointeuses connectées sont désactivées dans les paramètres.');
    return rows[0];
  }

  /** Ce que le programme du PC doit lire. */
  router.get('/', async (req, res) => {
    const { id, connection, ...device } = await sender(req);
    if (connection !== 'agent') throw new HttpError(400, 'Cette clé sert seulement à envoyer des pointages.');
    res.json({ device, since: await readSince(pool, id) });
  });

  router.post('/', async (req, res) => {
    const { id } = await sender(req);
    const data = bodySchema.parse(req.body ?? {});
    if (data.error) {
      await pool.query('UPDATE clock_devices SET last_attempt_at = now(), last_error = $2 WHERE id = $1', [id, data.error]);
      return void res.json({ received: 0, added: 0, rejected: 0, unknown: 0 });
    }
    if (data.users) await saveUsers(pool, data.users);
    const result = await ingest(pool, data.punches ?? [], 'pointeuse', id);
    await pool.query('UPDATE clock_devices SET last_attempt_at = now(), last_seen_at = now(), last_error = NULL WHERE id = $1', [id]);
    res.json(result);
  });
  return router;
}
