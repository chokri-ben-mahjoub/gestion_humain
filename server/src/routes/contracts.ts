import { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { requireAuth, visible, type Account } from '../auth.js';
import { transaction } from '../db/pool.js';
import { HttpError } from '../errors.js';
import { contractType, isoDate, optionalDate, optionalText, uuid } from '../validation.js';

/** Une échéance est annoncée ce nombre de jours à l'avance. */
const NOTICE_DAYS = 30;

const contractSchema = z.object({
  type: contractType,
  startDate: isoDate,
  endDate: optionalDate,
  trialEnd: optionalDate,
  note: optionalText,
});
const departureSchema = z.object({
  /** Vide : annule le départ. */
  date: optionalDate,
  reason: z.enum(['demission', 'licenciement', 'fin_contrat', 'fin_essai', 'retraite', 'autre'], 'Motif invalide.')
    .default('autre'),
});

export function checkContract(c: { type: string; startDate: string; endDate: string | null; trialEnd: string | null }) {
  if (!c.endDate && (c.type === 'cdd' || c.type === 'stage')) {
    throw new HttpError(400, 'Un CDD ou un stage doit avoir une date de fin.');
  }
  if (c.endDate && c.endDate < c.startDate) throw new HttpError(400, 'La fin du contrat précède son début.');
  if (c.trialEnd && (c.trialEnd < c.startDate || (c.endDate && c.trialEnd > c.endDate))) {
    throw new HttpError(400, 'La période d’essai doit se terminer pendant le contrat.');
  }
}

/** Contrats à renouveler ou à compléter, essais et départs proches, pour les personnes visibles. */
export async function deadlines(pool: pg.Pool, account: Account, today: string) {
  const { rows } = await pool.query(
    `WITH last AS (SELECT DISTINCT ON (employee_id) * FROM contracts ORDER BY employee_id, start_date DESC)
     SELECT e.id AS "employeeId", e.first_name || ' ' || e.last_name AS employee, x.kind, x.day
       FROM employees e
       LEFT JOIN last c ON c.employee_id = e.id AND e.departure_date IS NULL
       CROSS JOIN LATERAL (VALUES
         ('depart', e.departure_date, e.departure_date <= $2::date + $3::int),
         ('fin', c.end_date, c.end_date <= $2::date + $3::int),
         ('essai', c.trial_end, c.trial_end BETWEEN $2::date AND $2::date + $3::int),
         ('fin_manquante', NULL::date, c.type IN ('cdd', 'stage') AND c.end_date IS NULL)
       ) AS x (kind, day, due)
      WHERE ${visible(account, 1)} AND e.is_active AND x.due
      ORDER BY x.day NULLS LAST, e.last_name`,
    [account.id, today, NOTICE_DAYS],
  );
  return rows;
}

export function contractsRouter(pool: pg.Pool): Router {
  const router = Router();
  const admin = requireAuth(pool, 'admin_rh');

  /** Contrats et départ d'une personne : pour elle-même et les RH. */
  router.get('/employee/:id', requireAuth(pool), async (req, res) => {
    const id = uuid.parse(req.params.id);
    if (req.account!.role !== 'admin_rh' && id !== req.account!.id) throw new HttpError(404, 'Employé introuvable.');
    const [person, contracts] = await Promise.all([
      pool.query('SELECT departure_date AS date, departure_reason AS reason FROM employees WHERE id = $1', [id]),
      pool.query(
        `SELECT id, type, start_date AS "startDate", end_date AS "endDate", trial_end AS "trialEnd", note
           FROM contracts WHERE employee_id = $1 ORDER BY start_date DESC`, [id],
      ),
    ]);
    if (!person.rows[0]) throw new HttpError(404, 'Employé introuvable.');
    res.json({ contracts: contracts.rows, departure: person.rows[0].date ? person.rows[0] : null });
  });

  router.post('/employee/:id', admin, async (req, res) => {
    const employeeId = uuid.parse(req.params.id);
    const c = contractSchema.parse(req.body);
    checkContract(c);
    const id = await transaction(pool, async (client) => {
      const { rowCount } = await client.query('SELECT 1 FROM employees WHERE id = $1 FOR UPDATE', [employeeId]);
      if (!rowCount) throw new HttpError(404, 'Employé introuvable.');
      // Le contrat sans date de fin s'arrête la veille du nouveau.
      await client.query(
        `UPDATE contracts SET end_date = $2::date - 1, trial_end = least(trial_end, $2::date - 1)
          WHERE employee_id = $1 AND end_date IS NULL AND start_date < $2`,
        [employeeId, c.startDate],
      );
      const { rows } = await client.query(
        `INSERT INTO contracts (employee_id, type, start_date, end_date, trial_end, note)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [employeeId, c.type, c.startDate, c.endDate, c.trialEnd, c.note],
      );
      return rows[0].id as string;
    });
    res.status(201).json({ id });
  });

  router.put('/employee/:id/departure', admin, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const { date, reason } = departureSchema.parse(req.body);
    await transaction(pool, async (client) => {
      const { rows } = await client.query(
        `SELECT hire_date AS "hireDate", departure_date AS date, departure_reason AS reason,
                EXISTS (SELECT 1 FROM settlements s JOIN payslips p ON p.employee_id = s.employee_id AND p.month = s.month
                         WHERE s.employee_id = e.id) AS settled
           FROM employees e WHERE id = $1 FOR UPDATE`, [id],
      );
      const before = rows[0];
      if (!before) throw new HttpError(404, 'Employé introuvable.');
      if (date && date < before.hireDate) throw new HttpError(400, 'Le départ précède la date d’embauche.');
      if (before.date === date && (!date || before.reason === reason)) return;
      // Le solde de tout compte dépend de la date et du motif : il est à refaire.
      if (before.settled) throw new HttpError(409, 'Le solde de tout compte est validé : annulez d’abord la validation de la dernière fiche.');
      await client.query('DELETE FROM settlements WHERE employee_id = $1', [id]);
      await client.query(
        'UPDATE employees SET departure_date = $2, departure_reason = $3 WHERE id = $1', [id, date, date && reason],
      );
    });
    res.status(204).end();
  });

  router.put('/:id', admin, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const c = contractSchema.parse(req.body);
    checkContract(c);
    const { rowCount } = await pool.query(
      'UPDATE contracts SET type = $2, start_date = $3, end_date = $4, trial_end = $5, note = $6 WHERE id = $1',
      [id, c.type, c.startDate, c.endDate, c.trialEnd, c.note],
    );
    if (!rowCount) throw new HttpError(404, 'Contrat introuvable.');
    res.status(204).end();
  });

  router.delete('/:id', admin, async (req, res) => {
    const id = uuid.parse(req.params.id);
    await transaction(pool, async (client) => {
      // Verrou sur la fiche : deux suppressions simultanées ne retirent pas les deux derniers contrats.
      const { rows } = await client.query(
        `SELECT e.id, (SELECT count(*)::int FROM contracts WHERE employee_id = e.id) AS count
           FROM employees e WHERE e.id = (SELECT employee_id FROM contracts WHERE id = $1) FOR UPDATE`, [id],
      );
      if (!rows[0]) throw new HttpError(404, 'Contrat introuvable.');
      if (rows[0].count < 2) throw new HttpError(409, 'Gardez au moins un contrat.');
      await client.query('DELETE FROM contracts WHERE id = $1', [id]);
    });
    res.status(204).end();
  });

  return router;
}
