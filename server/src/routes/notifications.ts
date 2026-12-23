import { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { requireAuth, type Account } from '../auth.js';
import { now } from '../clock.js';
import { config } from '../config.js';
import { optionalId } from '../validation.js';
import { deadlines } from './contracts.js';

/**
 * Aligne les notifications d'échéance sur celles du tableau de bord : ajoute les nouvelles,
 * retire celles qui sont réglées. Fait à la lecture, sans tâche planifiée.
 */
async function syncDeadlines(pool: pg.Pool, account: Account): Promise<void> {
  const due = account.role === 'employe' ? [] : await deadlines(pool, account, now().day);
  const items = due.map((d) => ({ source: `echeance:${d.kind}:${d.employeeId}:${d.day ?? ''}`, data: d }));
  await pool.query(
    `WITH due AS (SELECT * FROM jsonb_to_recordset($2::jsonb) AS x (source text, data jsonb)),
          settled AS (DELETE FROM notifications
                       WHERE employee_id = $1 AND kind = 'echeance' AND source NOT IN (SELECT source FROM due))
     INSERT INTO notifications (employee_id, kind, source, data)
     SELECT $1, 'echeance', source, data FROM due ON CONFLICT DO NOTHING`,
    [account.id, JSON.stringify(items)],
  );
}

/** Écarte ce qui mène à une page fermée au rôle ($2 : pages fermées). */
const OPEN = `CASE WHEN kind = 'paie' OR data->>'about' IN ('pret', 'frais') THEN 'paie'
                   WHEN kind = 'evaluation' THEN 'evaluations'
                   WHEN data->>'about' = 'conge' THEN 'conges'
                   WHEN data->>'about' = 'administrative' THEN 'demandes'
                   ELSE '' END <> ALL ($2::text[])`;

export function notificationsRouter(pool: pg.Pool): Router {
  const router = Router();

  /** Mes trente dernières notifications et le nombre total de non lues. */
  router.get('/', requireAuth(pool), async (req, res) => {
    const { id, closedPages } = req.account!;
    await syncDeadlines(pool, req.account!);
    const [items, unread] = await Promise.all([
      pool.query(
        `SELECT id, kind, data, read_at IS NOT NULL AS read,
                to_char(created_at AT TIME ZONE $3, 'YYYY-MM-DD') AS day
           FROM notifications WHERE employee_id = $1 AND ${OPEN} ORDER BY created_at DESC, id LIMIT 30`,
        [id, closedPages, config.timeZone],
      ),
      pool.query(
        `SELECT count(*)::int AS count FROM notifications WHERE employee_id = $1 AND read_at IS NULL AND ${OPEN}`,
        [id, closedPages],
      ),
    ]);
    res.json({ unread: unread.rows[0].count, items: items.rows });
  });

  /** Marque une notification comme lue, ou toutes sans `id`. */
  router.post('/read', requireAuth(pool), async (req, res) => {
    const { id } = z.object({ id: optionalId }).parse(req.body ?? {});
    await pool.query(
      `UPDATE notifications SET read_at = now()
        WHERE employee_id = $1 AND read_at IS NULL AND ($2::uuid IS NULL OR id = $2)`,
      [req.account!.id, id],
    );
    res.status(204).end();
  });

  return router;
}
