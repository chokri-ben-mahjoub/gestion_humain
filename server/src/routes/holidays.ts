import { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { requireAuth } from '../auth.js';
import { now } from '../clock.js';
import { transaction } from '../db/pool.js';
import { HttpError } from '../errors.js';
import { isoDate } from '../validation.js';

const year = z.coerce.number('Année invalide.').int('Année invalide.').min(2000, 'Année invalide.').max(2100, 'Année invalide.');
const holidaySchema = z.object({
  day: isoDate,
  name: z.string().trim().min(2, 'Nom du jour férié requis.').max(80),
});

/** Fêtes tunisiennes à date fixe. Les fêtes religieuses, variables, sont saisies à la main. */
const FIXED: [string, string][] = [
  ['01-01', 'Nouvel an'], ['03-20', 'Fête de l’Indépendance'], ['04-09', 'Journée des Martyrs'],
  ['05-01', 'Fête du Travail'], ['07-25', 'Fête de la République'], ['08-13', 'Fête de la Femme'],
  ['10-15', 'Fête de l’Évacuation'], ['12-17', 'Fête de la Révolution'],
];

/** Recompte les jours des congés, en attente ou approuvés, qui touchent ces dates. */
async function recountLeaves(client: pg.PoolClient, days: string[]): Promise<void> {
  await client.query(
    `UPDATE leave_requests l
        SET days = (SELECT count(*) FROM generate_series(l.start_date, l.end_date, interval '1 day') d
                     WHERE extract(isodow FROM d) < 6
                       AND NOT EXISTS (SELECT 1 FROM holidays h WHERE h.day = d::date))
      WHERE l.status IN ('en_attente', 'approuve')
        AND EXISTS (SELECT 1 FROM unnest($1::date[]) x WHERE x BETWEEN l.start_date AND l.end_date)`,
    [days],
  );
}

export function holidaysRouter(pool: pg.Pool): Router {
  const router = Router();
  const admin = requireAuth(pool, 'admin_rh');

  router.get('/', requireAuth(pool), async (req, res) => {
    const value = year.parse(req.query.year ?? now().day.slice(0, 4));
    const { rows } = await pool.query(
      'SELECT day, name FROM holidays WHERE extract(year FROM day) = $1 ORDER BY day', [value],
    );
    res.json(rows);
  });

  router.post('/', admin, async (req, res) => {
    const { day, name } = holidaySchema.parse(req.body);
    await transaction(pool, async (client) => {
      const { rowCount } = await client.query(
        'INSERT INTO holidays (day, name) VALUES ($1, $2) ON CONFLICT DO NOTHING', [day, name],
      );
      if (!rowCount) throw new HttpError(409, 'Un jour férié existe déjà à cette date.');
      await recountLeaves(client, [day]);
    });
    res.status(201).json({ day, name });
  });

  /** Ajoute les fêtes à date fixe d'une année, sans toucher aux jours déjà saisis. */
  router.post('/fixed', admin, async (req, res) => {
    const value = z.object({ year }).parse(req.body).year;
    const added = await transaction(pool, async (client) => {
      const { rows } = await client.query<{ day: string }>(
        `INSERT INTO holidays (day, name) SELECT * FROM unnest($1::date[], $2::text[])
         ON CONFLICT DO NOTHING RETURNING day`,
        [FIXED.map(([date]) => `${value}-${date}`), FIXED.map(([, name]) => name)],
      );
      await recountLeaves(client, rows.map((r) => r.day));
      return rows.length;
    });
    res.status(201).json({ added });
  });

  router.delete('/:day', admin, async (req, res) => {
    const day = isoDate.parse(req.params.day);
    await transaction(pool, async (client) => {
      const { rowCount } = await client.query('DELETE FROM holidays WHERE day = $1', [day]);
      if (!rowCount) throw new HttpError(404, 'Jour férié introuvable.');
      await recountLeaves(client, [day]);
    });
    res.status(204).end();
  });

  return router;
}
