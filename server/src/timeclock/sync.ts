import type pg from 'pg';
import { now } from '../clock.js';
import { HttpError } from '../errors.js';
import { addDays } from './compute.js';
import { ingest, loadTimeclock, recompute, saveUsers } from './service.js';
import { explain, readDevice, type DeviceAddress } from './zk.js';

/** Un appareil renvoie toujours tout son contenu : seuls les pointages récents sont relus après la première fois. */
export async function readSince(pool: pg.Pool, deviceId: string): Promise<string> {
  const { rows } = await pool.query<{ last: string }>(
    'SELECT least(last_punch_at::date, $2::date) AS last FROM clock_devices WHERE id = $1 AND last_punch_at IS NOT NULL', [deviceId, now().day],
  );
  return rows[0] ? addDays(rows[0].last, -15) : '2000-01-01';
}

/** Lit un appareil depuis le serveur et enregistre ce qui est nouveau. */
export async function syncDevice(pool: pg.Pool, device: DeviceAddress & { id: string }): Promise<{ added: number; unknown: number; total: number }> {
  await pool.query('UPDATE clock_devices SET last_attempt_at = now() WHERE id = $1', [device.id]);
  let content;
  try {
    content = await readDevice(device);
  } catch (error) {
    await pool.query('UPDATE clock_devices SET last_error = $2 WHERE id = $1', [device.id, explain(error)]);
    throw new HttpError(502, explain(error));
  }
  const since = await readSince(pool, device.id);
  await saveUsers(pool, content.users);
  const { added, unknown } = await ingest(pool, content.punches.filter((p) => p.at >= since), 'pointeuse', device.id);
  await pool.query('UPDATE clock_devices SET last_seen_at = now(), last_error = NULL, serial = coalesce(serial, $2) WHERE id = $1', [device.id, content.serial])
    // Le même appareil déclaré deux fois : son numéro de série reste sur le premier.
    .catch(() => pool.query('UPDATE clock_devices SET last_seen_at = now(), last_error = NULL WHERE id = $1', [device.id]));
  return { added, unknown, total: content.punches.length };
}

/** Lecture périodique des appareils joignables par le serveur, et recalcul des derniers jours. Rend de quoi l'arrêter. */
export function startTimeclock(pool: pg.Pool): () => void {
  let running = false;
  let hour = '';
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      if ((await loadTimeclock(pool)).mode === 'aucune') return;
      // La mise à jour réserve l'appareil : un second serveur ne le lira pas en même temps.
      const { rows } = await pool.query<DeviceAddress & { id: string }>(
        `UPDATE clock_devices SET last_attempt_at = now()
          WHERE connection = 'direct' AND is_active AND (SELECT data->>'mode' FROM timeclock_settings) = 'appareils'
            AND (last_attempt_at IS NULL OR last_attempt_at <= now() - make_interval(mins => sync_minutes))
          RETURNING id, host, port, protocol, comm_key AS "commKey"`,
      );
      // Une panne est notée sur l'appareil et n'empêche pas de lire les autres.
      await Promise.all(rows.map((device) => syncDevice(pool, device).catch(() => undefined)));
      const { day, time } = now();
      if (hour !== `${day} ${time.slice(0, 2)}`) {
        await recompute(pool, { from: addDays(day, -7), to: day });
        hour = `${day} ${time.slice(0, 2)}`;
      }
    } catch (error) {
      console.error('Pointeuse :', error);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), 60_000);
  return () => clearInterval(timer);
}
