import { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { page, manages, requireAuth, visible, type Account } from '../auth.js';
import { now } from '../clock.js';
import { transaction } from '../db/pool.js';
import { workingDays } from '../days.js';
import { LEAVES, LEAVE_STATUSES, sendExcel, sheet } from '../excel.js';
import { HttpError } from '../errors.js';
import { clearNotifications, notifyDecision, notifyRequest } from '../notify.js';
import { isoDate, month, optionalText, uuid } from '../validation.js';

const createSchema = z.object({
  type: z.enum(['conge_paye', 'maladie', 'sans_solde', 'exceptionnel'], 'Type de congé invalide.'),
  startDate: isoDate,
  endDate: isoDate,
  reason: optionalText,
});
const decisionSchema = z.object({
  decision: z.enum(['approuve', 'refuse'], 'Décision invalide.'),
  comment: optionalText,
});

const FIELDS = `l.id, l.employee_id AS "employeeId", e.first_name || ' ' || e.last_name AS employee,
  l.type, l.start_date AS "startDate", l.end_date AS "endDate", l.days, l.reason, l.status,
  l.decision_comment AS "decisionComment", l.created_at AS "createdAt",
  a.first_name || ' ' || a.last_name AS "decidedBy"`;
const FROM = `FROM leave_requests l
  JOIN employees e ON e.id = l.employee_id
  LEFT JOIN employees a ON a.id = l.decided_by`;

const yearSchema = z.coerce.number('Année invalide.').int().min(2000, 'Année invalide.').max(2100, 'Année invalide.');

interface Balance {
  employeeId: string; matricule: string; employee: string; department: string | null;
  allowance: number; taken: number; pending: number; remaining: number;
}

/** Soldes de congés payés d'une année civile. `where` porte sur `e` ; `$1` est un identifiant, `$2` l'année. */
async function balances(db: pg.Pool | pg.PoolClient, where: string, id: string, year: number): Promise<Balance[]> {
  const { rows } = await db.query<Omit<Balance, 'remaining'>>(
    `SELECT e.id AS "employeeId", e.matricule, e.first_name || ' ' || e.last_name AS employee, d.name AS department,
            e.annual_leave_days AS allowance,
            coalesce(sum(l.days) FILTER (WHERE l.status = 'approuve'), 0)::int AS taken,
            coalesce(sum(l.days) FILTER (WHERE l.status = 'en_attente'), 0)::int AS pending
       FROM employees e
       LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN leave_requests l ON l.employee_id = e.id AND l.type = 'conge_paye'
            AND extract(year FROM l.start_date) = $2::int
      WHERE ${where} GROUP BY e.id, d.name ORDER BY e.last_name, e.first_name`,
    [id, year],
  );
  return rows.map((b) => ({ ...b, remaining: b.allowance - b.taken - b.pending }));
}

/** Solde de congés payés d'une personne pour l'année civile. */
export async function balanceOf(db: pg.Pool | pg.PoolClient, employeeId: string, year: number) {
  const { allowance, taken, pending, remaining } = (await balances(db, 'e.id = $1', employeeId, year))[0]!;
  return { allowance, taken, pending, remaining };
}

/** Soldes des comptes actifs que la personne connectée peut voir, déjà embauchés cette année-là. */
const teamBalances = (pool: pg.Pool, account: Account, year: number) =>
  balances(pool, `${visible(account, 1)} AND e.is_active AND e.hire_date <= make_date($2::int, 12, 31)`, account.id, year);

/** Personne ne valide sa propre demande, sauf un administrateur sans responsable. */
export function canDecide(account: Account, owner: { id: string; managerId: string | null }): boolean {
  if (owner.id === account.id) return account.role === 'admin_rh' && !account.managerId;
  return manages(account, owner);
}

export function leavesRouter(pool: pg.Pool): Router {
  const router = Router();

  /** `scope=miennes` : mes demandes. `scope=equipe` : celles que je peux voir des autres. */
  router.get('/', requireAuth(pool), async (req, res) => {
    const query = z.object({
      scope: z.enum(['miennes', 'equipe']).default('miennes'),
      status: z.enum(['en_attente', 'approuve', 'refuse', 'annule', '']).default(''),
    }).parse(req.query);
    const account = req.account!;
    const params: unknown[] = [account.id];
    const where = query.scope === 'miennes' ? ['l.employee_id = $1'] : [visible(account, 1), 'l.employee_id <> $1'];
    // La demande d'un administrateur sans responsable reste visible dans sa file à valider.
    if (query.scope === 'equipe' && account.role === 'admin_rh' && !account.managerId) where.pop();
    if (query.status) {
      params.push(query.status);
      where.push(`l.status = $${params.length}`);
    }
    const { rows } = await pool.query(
      `SELECT ${FIELDS}, e.manager_id AS "managerId" ${FROM} WHERE ${where.join(' AND ')}
        ORDER BY (l.status = 'en_attente') DESC, l.start_date DESC LIMIT 200`, params,
    );
    res.json(rows.map(({ managerId, ...leave }) => ({
      ...leave,
      canDecide: leave.status === 'en_attente' && canDecide(account, { id: leave.employeeId, managerId }),
    })));
  });

  /** Demandes de l'année, tous statuts, des personnes visibles. */
  router.get('/export', requireAuth(pool, 'admin_rh', 'manager'), async (req, res) => {
    const year = yearSchema.parse(req.query.year);
    const { rows } = await pool.query(
      `SELECT ${FIELDS}, e.matricule, d.name AS department ${FROM} LEFT JOIN departments d ON d.id = e.department_id
        WHERE ${visible(req.account!, 1)} AND l.start_date <= make_date($2, 12, 31) AND l.end_date >= make_date($2, 1, 1)
        ORDER BY l.start_date, e.last_name, e.first_name`,
      [req.account!.id, year],
    );
    await sendExcel(res, `conges-${year}.xlsx`, [sheet('Congés', [
      { title: 'Matricule', width: 12, value: (l) => l.matricule },
      { title: 'Employé', width: 26, value: (l) => l.employee },
      { title: 'Service', width: 18, value: (l) => l.department },
      { title: 'Type', width: 15, value: (l) => LEAVES[l.type] },
      { title: 'Début', width: 13, kind: 'date', value: (l) => l.startDate },
      { title: 'Fin', width: 13, kind: 'date', value: (l) => l.endDate },
      { title: 'Jours ouvrés', width: 9, kind: 'number', value: (l) => l.days },
      { title: 'Statut', width: 13, value: (l) => LEAVE_STATUSES[l.status] },
      { title: 'Motif', width: 32, value: (l) => l.reason },
      { title: 'Traité par', width: 24, value: (l) => l.decidedBy },
      { title: 'Commentaire', width: 32, value: (l) => l.decisionComment },
    ], rows)]);
  });

  router.get('/balance', requireAuth(pool), async (req, res) => {
    res.json(await balanceOf(pool, req.account!.id, Number(now().day.slice(0, 4))));
  });

  router.get('/balances', requireAuth(pool, 'admin_rh', 'manager'), async (req, res) => {
    res.json(await teamBalances(pool, req.account!, yearSchema.parse(req.query.year)));
  });

  router.get('/balances/export', requireAuth(pool, 'admin_rh', 'manager'), async (req, res) => {
    const year = yearSchema.parse(req.query.year);
    await sendExcel(res, `soldes-conges-${year}.xlsx`, [sheet('Soldes de congés', [
      { title: 'Matricule', width: 12, value: (b) => b.matricule },
      { title: 'Employé', width: 26, value: (b) => b.employee },
      { title: 'Service', width: 18, value: (b) => b.department },
      { title: 'Droit annuel', width: 10, kind: 'number', value: (b) => b.allowance },
      { title: 'Pris', width: 9, kind: 'number', value: (b) => b.taken },
      { title: 'En attente', width: 10, kind: 'number', value: (b) => b.pending },
      { title: 'Restant', width: 10, kind: 'number', value: (b) => b.remaining },
    ], await teamBalances(pool, req.account!, year))]);
  });

  /** Absences approuvées ou en attente qui touchent le mois demandé. */
  router.get('/calendar', page('planning'), requireAuth(pool, 'admin_rh', 'manager'), async (req, res) => {
    const value = month.parse(req.query.month);
    const { rows } = await pool.query(
      `SELECT ${FIELDS} ${FROM}
        WHERE ${visible(req.account!, 1)} AND l.status IN ('approuve', 'en_attente')
          AND daterange(l.start_date, l.end_date, '[]')
              && daterange($2::date, ($2::date + interval '1 month')::date, '[)')
        ORDER BY e.last_name, e.first_name, l.start_date`,
      [req.account!.id, `${value}-01`],
    );
    res.json(rows);
  });

  router.post('/', requireAuth(pool), async (req, res) => {
    const data = createSchema.parse(req.body);
    if (data.endDate < data.startDate) throw new HttpError(400, 'La date de fin précède la date de début.');
    if (data.startDate.slice(0, 4) !== data.endDate.slice(0, 4)) {
      throw new HttpError(400, 'Faites une demande par année civile.');
    }
    const created = await transaction(pool, async (client) => {
      // Verrou sur la fiche : deux demandes simultanées ne dépassent pas le solde.
      const person = await client.query(
        'SELECT departure_date AS departure FROM employees WHERE id = $1 FOR UPDATE', [req.account!.id],
      );
      const { departure } = person.rows[0] as { departure: string | null };
      if (departure && data.endDate > departure) throw new HttpError(400, 'Cette période dépasse votre date de départ.');
      // Le calendrier ne change pas entre le décompte et l'enregistrement de la demande.
      await client.query('LOCK TABLE holidays IN SHARE MODE');
      const holidays = await client.query<{ day: string }>(
        'SELECT day FROM holidays WHERE day BETWEEN $1 AND $2', [data.startDate, data.endDate],
      );
      const days = workingDays(data.startDate, data.endDate, new Set(holidays.rows.map((h) => h.day)));
      if (!days) throw new HttpError(400, 'La période ne contient aucun jour ouvré.');
      if (data.type === 'conge_paye') {
        const balance = await balanceOf(client, req.account!.id, Number(data.startDate.slice(0, 4)));
        if (days > balance.remaining) {
          throw new HttpError(409, `Solde insuffisant : il vous reste ${balance.remaining} jour(s).`);
        }
      }
      const { rows } = await client.query(
        `INSERT INTO leave_requests (employee_id, type, start_date, end_date, days, reason)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [req.account!.id, data.type, data.startDate, data.endDate, days, data.reason],
      );
      const id = rows[0].id as string;
      const { type, startDate, endDate } = data;
      await notifyRequest(client, 'conge', id, req.account!.id, req.account!.id, { type, startDate, endDate });
      return { id, days };
    });
    res.status(201).json(created);
  });

  router.post('/:id/decision', requireAuth(pool, 'admin_rh', 'manager'), async (req, res) => {
    const id = uuid.parse(req.params.id);
    const data = decisionSchema.parse(req.body);
    const { rows } = await pool.query(
      `SELECT e.id, e.manager_id AS "managerId", l.type, l.start_date AS "startDate", l.end_date AS "endDate"
         FROM leave_requests l
         JOIN employees e ON e.id = l.employee_id WHERE l.id = $1`, [id],
    );
    if (!rows[0] || !canDecide(req.account!, rows[0])) throw new HttpError(404, 'Demande introuvable.');
    const { id: employeeId, type, startDate, endDate } = rows[0];
    await transaction(pool, async (client) => {
      const updated = await client.query(
        `UPDATE leave_requests SET status = $2, decision_comment = $3, decided_by = $4, decided_at = now()
          WHERE id = $1 AND status = 'en_attente'`,
        [id, data.decision, data.comment, req.account!.id],
      );
      if (!updated.rowCount) throw new HttpError(409, 'Cette demande a déjà été traitée.');
      await notifyDecision(client, 'conge', id, employeeId, req.account!.id, data.decision, { type, startDate, endDate });
    });
    res.status(204).end();
  });

  router.post('/:id/cancel', requireAuth(pool), async (req, res) => {
    const id = uuid.parse(req.params.id);
    await transaction(pool, async (client) => {
      const updated = await client.query(
        `UPDATE leave_requests SET status = 'annule'
          WHERE id = $1 AND employee_id = $2 AND status = 'en_attente'`,
        [id, req.account!.id],
      );
      if (!updated.rowCount) throw new HttpError(409, 'Seule une demande en attente peut être annulée.');
      await clearNotifications(client, `conge:${id}`);
    });
    res.status(204).end();
  });

  return router;
}
