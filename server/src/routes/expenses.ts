import { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { requireAuth } from '../auth.js';
import { now } from '../clock.js';
import { transaction } from '../db/pool.js';
import { HttpError } from '../errors.js';
import { decodeHeader, fileBody, receivedFile } from '../files.js';
import { notifyDecision, notifyRequest } from '../notify.js';
import { isoDate, optionalId, optionalText, uuid } from '../validation.js';
import { canDecide } from './leaves.js';

/** Chaque note porte un reçu : le nombre en attente est borné pour ménager la base. */
const MAX_PENDING = 30;

const expenseSchema = z.object({
  category: z.enum(['transport', 'repas', 'hebergement', 'fournitures', 'autre'], 'Type invalide.'),
  day: isoDate,
  amount: z.coerce.number('Montant invalide.').min(0.001, 'Le montant doit être positif.').max(1_000_000, 'Montant invalide.'),
  note: optionalText,
  /** Saisie par les RH au nom d'une personne. */
  employeeId: optionalId,
});
const decisionSchema = z.object({
  decision: z.enum(['approuve', 'refuse'], 'Décision invalide.'),
  comment: optionalText,
});

interface Expense {
  employeeId: string; managerId: string | null; category: string; amount: number; status: string;
  paidMonth: string | null; paidOn: string | null;
}

/** Verrouille la personne, comme la validation d'une fiche de paie, puis lit l'état à jour de la note. */
async function lockExpense(client: pg.PoolClient, id: string): Promise<Expense> {
  await client.query(
    'SELECT 1 FROM employees WHERE id = (SELECT employee_id FROM expenses WHERE id = $1) FOR UPDATE', [id],
  );
  const { rows } = await client.query<Expense>(
    `SELECT x.employee_id AS "employeeId", e.manager_id AS "managerId", x.category, x.amount::float8 AS amount,
            x.status, x.paid_month AS "paidMonth", x.paid_on AS "paidOn"
       FROM expenses x JOIN employees e ON e.id = x.employee_id WHERE x.id = $1`, [id],
  );
  if (!rows[0]) throw new HttpError(404, 'Note de frais introuvable.');
  return rows[0];
}

export function expensesRouter(pool: pg.Pool): Router {
  const router = Router();
  const admin = requireAuth(pool, 'admin_rh');

  /** `scope=miennes` : les miennes. `scope=toutes` : celles de tout le monde, pour les RH. */
  router.get('/', requireAuth(pool), async (req, res) => {
    const { scope } = z.object({ scope: z.enum(['miennes', 'toutes']).default('miennes') }).parse(req.query);
    const account = req.account!;
    if (scope === 'toutes' && account.role !== 'admin_rh') throw new HttpError(403, 'Accès non autorisé.');
    const { rows } = await pool.query(
      `SELECT x.id, x.employee_id AS "employeeId", e.first_name || ' ' || e.last_name AS employee,
              e.manager_id AS "managerId", x.category, x.day, x.amount::float8 AS amount, x.note, x.status,
              x.receipt_name AS receipt, x.decision_comment AS "decisionComment",
              d.first_name || ' ' || d.last_name AS "decidedBy", x.paid_month AS "paidMonth", x.paid_on AS "paidOn"
         FROM expenses x JOIN employees e ON e.id = x.employee_id
         LEFT JOIN employees d ON d.id = x.decided_by
        WHERE $2 OR x.employee_id = $1
        ORDER BY (x.status = 'en_attente') DESC,
                 (x.status = 'approuve' AND x.paid_month IS NULL AND x.paid_on IS NULL) DESC, x.created_at DESC
        LIMIT 300`,
      [account.id, scope === 'toutes'],
    );
    res.json(rows.map(({ managerId, ...expense }) => ({
      ...expense,
      canDecide: account.role === 'admin_rh' && expense.status === 'en_attente'
        && canDecide(account, { id: expense.employeeId, managerId }),
    })));
  });

  /** Le corps est le reçu ; la dépense est décrite en JSON dans l'en-tête X-Depense. */
  router.post('/', requireAuth(pool), fileBody, async (req, res) => {
    let described: unknown = {};
    try { described = JSON.parse(decodeHeader(req.get('X-Depense'))); } catch { /* refusé par le schéma */ }
    const d = expenseSchema.parse(described);
    const employeeId = d.employeeId ?? req.account!.id;
    if (employeeId !== req.account!.id && req.account!.role !== 'admin_rh') throw new HttpError(403, 'Accès non autorisé.');
    if (d.day > now().day) throw new HttpError(400, 'La date de la dépense est à venir.');
    const receipt = receivedFile(req);
    if (!receipt || receipt.name.toLowerCase().endsWith('.docx')) {
      throw new HttpError(400, 'Reçu accepté en PDF, JPEG ou PNG.');
    }
    const id = await transaction(pool, async (client) => {
      const person = await client.query('SELECT 1 FROM employees WHERE id = $1 FOR UPDATE', [employeeId]);
      if (!person.rowCount) throw new HttpError(404, 'Employé introuvable.');
      const pending = await client.query(
        `SELECT count(*)::int AS n FROM expenses WHERE employee_id = $1 AND status = 'en_attente'`, [employeeId],
      );
      if (pending.rows[0].n >= MAX_PENDING) throw new HttpError(409, 'Trop de notes de frais en attente.');
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO expenses (employee_id, category, day, amount, note, receipt_name, receipt_mime, receipt)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [employeeId, d.category, d.day, d.amount, d.note, receipt.name, receipt.mime, receipt.content],
      );
      await notifyRequest(client, 'frais', rows[0]!.id, employeeId, req.account!.id, { type: d.category, amount: d.amount });
      return rows[0]!.id;
    });
    res.status(201).json({ id });
  });

  /** Reçu : pour la personne et les RH. */
  router.get('/:id/receipt', requireAuth(pool), async (req, res) => {
    const { rows: [x] } = await pool.query(
      'SELECT receipt_name AS name, receipt_mime AS mime, receipt FROM expenses WHERE id = $1 AND (employee_id = $2 OR $3)',
      [uuid.parse(req.params.id), req.account!.id, req.account!.role === 'admin_rh'],
    );
    if (!x) throw new HttpError(404, 'Note de frais introuvable.');
    res.attachment(x.name).type(x.mime).send(x.receipt);
  });

  router.post('/:id/decision', admin, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const { decision, comment } = decisionSchema.parse(req.body);
    await transaction(pool, async (client) => {
      const x = await lockExpense(client, id);
      if (!canDecide(req.account!, { id: x.employeeId, managerId: x.managerId })) {
        throw new HttpError(403, 'Vous ne pouvez pas traiter votre propre demande.');
      }
      if (x.status !== 'en_attente') throw new HttpError(409, 'Cette demande a déjà été traitée.');
      await client.query(
        'UPDATE expenses SET status = $2, decision_comment = $3, decided_by = $4, decided_at = now() WHERE id = $1',
        [id, decision, comment, req.account!.id],
      );
      await notifyDecision(client, 'frais', id, x.employeeId, req.account!.id, decision, { type: x.category, amount: x.amount });
    });
    res.status(204).end();
  });

  /** La personne retire sa note en attente ; les RH annulent aussi un accord pas encore remboursé. */
  router.post('/:id/cancel', requireAuth(pool), async (req, res) => {
    const id = uuid.parse(req.params.id);
    await transaction(pool, async (client) => {
      const x = await lockExpense(client, id);
      const isAdmin = req.account!.role === 'admin_rh';
      if (!isAdmin && x.employeeId !== req.account!.id) throw new HttpError(404, 'Note de frais introuvable.');
      if (x.status !== 'en_attente' && !(isAdmin && x.status === 'approuve' && !x.paidMonth && !x.paidOn)) {
        throw new HttpError(409, 'Cette demande ne peut plus être annulée.');
      }
      await client.query(`UPDATE expenses SET status = 'annule' WHERE id = $1`, [id]);
      await notifyDecision(client, 'frais', id, x.employeeId, req.account!.id, 'annule', { type: x.category, amount: x.amount });
    });
    res.status(204).end();
  });

  /** Note le remboursement versé hors paie, ou revient dessus. */
  router.put('/:id/paid', admin, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const { paid } = z.object({ paid: z.boolean() }).parse(req.body);
    await transaction(pool, async (client) => {
      const x = await lockExpense(client, id);
      if (x.status !== 'approuve') throw new HttpError(409, 'Cette demande n’est pas approuvée.');
      if (x.paidMonth) throw new HttpError(409, 'Cette note est déjà remboursée sur une fiche de paie.');
      await client.query('UPDATE expenses SET paid_on = $2 WHERE id = $1', [id, paid ? x.paidOn ?? now().day : null]);
    });
    res.status(204).end();
  });

  return router;
}
