import { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { requireAuth } from '../auth.js';
import { transaction } from '../db/pool.js';
import { HttpError } from '../errors.js';
import { notifyDecision, notifyRequest } from '../notify.js';
import { month, optionalId, optionalText, uuid } from '../validation.js';
import { canDecide } from './leaves.js';

const amount = z.coerce.number('Montant invalide.').min(0.001, 'Le montant doit être positif.')
  .max(100_000_000, 'Montant invalide.');
const requestSchema = z.object({
  kind: z.enum(['avance', 'pret'], 'Type invalide.'),
  amount,
  reason: optionalText,
  /** Saisie par les RH au nom d'une personne. */
  employeeId: optionalId,
});
const planSchema = z.object({ installment: amount, firstMonth: month });
const decisionSchema = z.discriminatedUnion('decision', [
  planSchema.extend({ decision: z.literal('approuve'), comment: optionalText }),
  z.object({ decision: z.literal('refuse'), comment: optionalText }),
], 'Décision invalide.');

const REPAID = '(SELECT coalesce(sum(r.amount), 0) FROM loan_repayments r WHERE r.loan_id = l.id)';

interface Loan {
  id: string; employeeId: string; managerId: string | null; kind: 'avance' | 'pret'; status: string; amount: number; repaid: number;
}

/** Verrouille la personne, comme la validation d'une fiche de paie, puis lit l'état à jour du prêt. */
async function lockLoan(client: pg.PoolClient, id: string): Promise<Loan> {
  await client.query(
    'SELECT 1 FROM employees WHERE id = (SELECT employee_id FROM loans WHERE id = $1) FOR UPDATE', [id],
  );
  const { rows } = await client.query<Loan>(
    `SELECT l.id, l.employee_id AS "employeeId", e.manager_id AS "managerId", l.kind, l.status,
            l.amount::float8 AS amount, ${REPAID}::float8 AS repaid
       FROM loans l JOIN employees e ON e.id = l.employee_id WHERE l.id = $1`, [id],
  );
  if (!rows[0]) throw new HttpError(404, 'Demande introuvable.');
  return rows[0];
}

export function loansRouter(pool: pg.Pool): Router {
  const router = Router();
  const admin = requireAuth(pool, 'admin_rh');

  /** `scope=miennes` : les miennes. `scope=toutes` : celles de tout le monde, pour les RH. */
  router.get('/', requireAuth(pool), async (req, res) => {
    const { scope } = z.object({ scope: z.enum(['miennes', 'toutes']).default('miennes') }).parse(req.query);
    const account = req.account!;
    if (scope === 'toutes' && account.role !== 'admin_rh') throw new HttpError(403, 'Accès non autorisé.');
    const { rows } = await pool.query(
      `SELECT l.id, l.employee_id AS "employeeId", e.first_name || ' ' || e.last_name AS employee,
              e.manager_id AS "managerId", l.kind, l.amount::float8 AS amount, l.reason, l.status,
              l.installment::float8 AS installment, l.first_month AS "firstMonth",
              l.decision_comment AS "decisionComment", d.first_name || ' ' || d.last_name AS "decidedBy",
              (l.amount - ${REPAID})::float8 AS remaining,
              coalesce((SELECT json_agg(json_build_object('id', r.id, 'month', r.month, 'amount', r.amount::float8,
                          'day', to_char(r.created_at, 'YYYY-MM-DD')) ORDER BY r.created_at)
                          FROM loan_repayments r WHERE r.loan_id = l.id), '[]') AS repayments
         FROM loans l JOIN employees e ON e.id = l.employee_id
         LEFT JOIN employees d ON d.id = l.decided_by
        WHERE $2 OR l.employee_id = $1
        ORDER BY (l.status = 'en_attente') DESC, (l.status = 'approuve' AND l.amount > ${REPAID}) DESC, l.created_at DESC
        LIMIT 300`,
      [account.id, scope === 'toutes'],
    );
    res.json(rows.map(({ managerId, ...loan }) => ({
      ...loan,
      canDecide: account.role === 'admin_rh' && loan.status === 'en_attente'
        && canDecide(account, { id: loan.employeeId, managerId }),
    })));
  });

  router.post('/', requireAuth(pool), async (req, res) => {
    const d = requestSchema.parse(req.body);
    const employeeId = d.employeeId ?? req.account!.id;
    if (employeeId !== req.account!.id && req.account!.role !== 'admin_rh') throw new HttpError(403, 'Accès non autorisé.');
    const person = await pool.query('SELECT 1 FROM employees WHERE id = $1', [employeeId]);
    if (!person.rowCount) throw new HttpError(404, 'Employé introuvable.');
    const id = await transaction(pool, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO loans (employee_id, kind, amount, reason) VALUES ($1, $2, $3, $4)
         ON CONFLICT DO NOTHING RETURNING id`,
        [employeeId, d.kind, d.amount, d.reason],
      );
      if (!rows[0]) throw new HttpError(409, 'Une demande est déjà en attente.');
      await notifyRequest(client, 'pret', rows[0].id, employeeId, req.account!.id, { type: d.kind });
      return rows[0].id;
    });
    res.status(201).json({ id });
  });

  router.post('/:id/decision', admin, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const d = decisionSchema.parse(req.body);
    await transaction(pool, async (client) => {
      const loan = await lockLoan(client, id);
      if (!canDecide(req.account!, { id: loan.employeeId, managerId: loan.managerId })) {
        throw new HttpError(403, 'Vous ne pouvez pas traiter votre propre demande.');
      }
      if (loan.status !== 'en_attente') throw new HttpError(409, 'Cette demande a déjà été traitée.');
      const plan = d.decision === 'approuve' ? d : null;
      if (plan && plan.installment > loan.amount) throw new HttpError(400, 'La mensualité dépasse le montant accordé.');
      await client.query(
        `UPDATE loans SET status = $2, installment = $3, first_month = $4, decision_comment = $5,
                decided_by = $6, decided_at = now() WHERE id = $1`,
        [id, d.decision, plan?.installment ?? null, plan?.firstMonth ?? null, d.comment, req.account!.id],
      );
      await notifyDecision(client, 'pret', id, loan.employeeId, req.account!.id, d.decision, { type: loan.kind });
    });
    res.status(204).end();
  });

  /** Change la suite du remboursement ; les retenues déjà validées restent. */
  router.put('/:id/plan', admin, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const plan = planSchema.parse(req.body);
    await transaction(pool, async (client) => {
      const loan = await lockLoan(client, id);
      if (loan.status !== 'approuve') throw new HttpError(409, 'Cette demande n’est pas approuvée.');
      if (plan.installment > loan.amount) throw new HttpError(400, 'La mensualité dépasse le montant accordé.');
      await client.query('UPDATE loans SET installment = $2, first_month = $3 WHERE id = $1',
        [id, plan.installment, plan.firstMonth]);
    });
    res.status(204).end();
  });

  /** La personne retire sa demande en attente ; les RH annulent aussi un accord que rien n'a encore remboursé. */
  router.post('/:id/cancel', requireAuth(pool), async (req, res) => {
    const id = uuid.parse(req.params.id);
    await transaction(pool, async (client) => {
      const loan = await lockLoan(client, id);
      const isAdmin = req.account!.role === 'admin_rh';
      if (!isAdmin && loan.employeeId !== req.account!.id) throw new HttpError(404, 'Demande introuvable.');
      if (loan.status !== 'en_attente' && !(isAdmin && loan.status === 'approuve' && loan.repaid === 0)) {
        throw new HttpError(409, 'Cette demande ne peut plus être annulée.');
      }
      await client.query(`UPDATE loans SET status = 'annule' WHERE id = $1`, [id]);
      await notifyDecision(client, 'pret', id, loan.employeeId, req.account!.id, 'annule', { type: loan.kind });
    });
    res.status(204).end();
  });

  /** Remboursement versé directement, hors paie. */
  router.post('/:id/repayments', admin, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const paid = z.object({ amount }).parse(req.body).amount;
    await transaction(pool, async (client) => {
      const loan = await lockLoan(client, id);
      if (loan.status !== 'approuve') throw new HttpError(409, 'Cette demande n’est pas approuvée.');
      // Comparé en millimes, pour ignorer les erreurs d'arrondi.
      if (Math.round(paid * 1000) > Math.round((loan.amount - loan.repaid) * 1000)) {
        throw new HttpError(400, 'Le versement dépasse le reste à payer.');
      }
      await client.query('INSERT INTO loan_repayments (loan_id, amount) VALUES ($1, $2)', [id, paid]);
    });
    res.status(204).end();
  });

  router.delete('/repayments/:id', admin, async (req, res) => {
    const { rowCount } = await pool.query(
      'DELETE FROM loan_repayments WHERE id = $1 AND month IS NULL', [uuid.parse(req.params.id)],
    );
    if (!rowCount) throw new HttpError(404, 'Versement introuvable.');
    res.status(204).end();
  });

  return router;
}
