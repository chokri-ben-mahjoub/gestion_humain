import express, { Router, type Request } from 'express';
import type pg from 'pg';
import { config } from '../config.js';
import { connectionIp, limit } from '../rateLimit.js';
import { ingest, loadTimeclock, saveUsers } from '../timeclock/service.js';

/** Décalage du fuseau de l'entreprise : en heures s'il est entier, sinon en minutes. L'appareil règle son horloge avec. */
function offset(): number {
  const name = new Intl.DateTimeFormat('en-US', { timeZone: config.timeZone, timeZoneName: 'longOffset' })
    .formatToParts(new Date()).find((p) => p.type === 'timeZoneName')!.value;
  const m = /GMT([+-])(\d{2}):(\d{2})/.exec(name);
  if (!m) return 0;
  const minutes = (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
  return minutes % 60 ? minutes : minutes / 60;
}

/**
 * Pointeuses ZKTeco qui envoient elles-mêmes leurs pointages (menu « Cloud Server » ou « ADMS »).
 * Leur protocole ne prévoit pas de mot de passe : seul un numéro de série enregistré est accepté,
 * et l'administrateur peut le limiter à une adresse Internet.
 */
export function iclockRouter(pool: pg.Pool): Router {
  const router = Router();
  // Un appareil appelle toutes les dix secondes environ ; plusieurs peuvent partager une adresse.
  router.use(limit(5000, 'Trop de requêtes.'));
  router.use(express.raw({ type: () => true, limit: '5mb' }));

  /** Appareil reconnu, dont le passage est noté ; rien s'il n'est pas autorisé. */
  async function device(req: Request): Promise<{ id: string; stamp: string | null } | undefined> {
    const serial = typeof req.query.SN === 'string' ? req.query.SN.trim() : '';
    if (!serial || (await loadTimeclock(pool)).mode !== 'appareils') return undefined;
    const { rows } = await pool.query<{ id: string; stamp: string | null }>(
      `UPDATE clock_devices SET last_seen_at = now(), last_error = NULL, last_ip = $2
        WHERE upper(serial) = upper($1) AND connection = 'push' AND is_active AND (allowed_ip IS NULL OR allowed_ip = $2)
        RETURNING id, push_stamp AS stamp`,
      [serial, connectionIp(req)],
    );
    return rows[0];
  }

  router.get(['/cdata', '/cdata.aspx'], async (req, res) => {
    const found = await device(req);
    if (!found) return void res.status(403).type('text/plain').send('ERROR');
    res.type('text/plain').send([
      `GET OPTION FROM: ${String(req.query.SN).replace(/[^\w-]/g, '')}`,
      `ATTLOGStamp=${found.stamp ?? 0}`, 'OPERLOGStamp=0', 'ATTPHOTOStamp=None', 'ErrorDelay=60', 'Delay=10',
      'TransTimes=00:00;14:05', 'TransInterval=1',
      // Les pointages et les noms seulement : ni empreintes, ni visages, ni photos.
      'TransFlag=TransData AttLog\tEnrollUser\tChgUser',
      `TimeZone=${offset()}`, 'Realtime=1', 'Encrypt=None', '',
    ].join('\n'));
  });

  router.post(['/cdata', '/cdata.aspx'], async (req, res) => {
    const found = await device(req);
    if (!found) return void res.status(403).type('text/plain').send('ERROR');
    const lines = (Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '').split(/\r?\n/).filter((l) => l.trim());
    const table = String(req.query.table ?? '').toUpperCase();
    if (table === 'ATTLOG') {
      // Numéro, date et heure, puis l'état et le mode de vérification, dont le calcul ne dépend pas.
      const punches = lines.map((l) => l.split('\t')).map(([pin = '', at = '']) => ({ pin, at: at.trim().replace(' ', 'T') }));
      await ingest(pool, punches, 'pointeuse', found.id);
      const stamp = String(req.query.Stamp ?? '');
      if (/^\d{1,20}$/.test(stamp)) await pool.query('UPDATE clock_devices SET push_stamp = $2 WHERE id = $1', [found.id, stamp]);
    } else if (table === 'OPERLOG' || table === 'USERINFO') {
      const users = lines.filter((l) => /^USER\s/i.test(l)).map((l) => ({
        pin: /\bPIN=([^\t]*)/i.exec(l)?.[1] ?? '', name: /\bName=([^\t]*)/i.exec(l)?.[1] ?? '',
      }));
      await saveUsers(pool, users);
    }
    res.type('text/plain').send(`OK: ${lines.length}`);
  });

  // Aucune commande n'est jamais envoyée à l'appareil.
  router.get(['/getrequest', '/getrequest.aspx', '/ping'], async (req, res) => {
    const found = await device(req);
    res.status(found ? 200 : 403).type('text/plain').send(found ? 'OK' : 'ERROR');
  });
  router.post(['/devicecmd', '/devicecmd.aspx'], async (req, res) => {
    const found = await device(req);
    res.status(found ? 200 : 403).type('text/plain').send(found ? 'OK' : 'ERROR');
  });
  router.use((_req, res) => { res.status(404).type('text/plain').send('ERROR'); });
  return router;
}
