import { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { requireAuth, visible, type Account } from '../auth.js';
import { now } from '../clock.js';
import { transaction } from '../db/pool.js';
import { HttpError } from '../errors.js';
import { notifyDecision, notifyRequest } from '../notify.js';
import { dayKind, extraMinutes } from '../payroll/compute.js';
import { loadSettings } from '../payroll/settings.js';
import { isoDate, month, optionalId, optionalText, uuid } from '../validation.js';
import { canDecide } from './leaves.js';

const createSchema = z.object({
  day: isoDate,
  minutes: z.coerce.number('Durée invalide.').int('Durée invalide.').min(15, 'Au moins 15 minutes.').max(960, 'Au plus 16 heures.'),
  reason: optionalText,
  /** Saisie par le responsable ou les RH au nom d'une personne : acceptée d'office. */
  employeeId: optionalId,
});
const decisionSchema = z.object({
  decision: z.enum(['approuve', 'refuse'], 'Décision invalide.'),
  comment: optionalText,
});

interface Request { employeeId: string; managerId: string | null; day: string; minutes: number; status: string }

/** Une fiche validée est figée : ses heures ne changent plus. */
async function checkOpen(client: pg.PoolClient, employeeId: string, day: string): Promise<void> {
  const { rowCount } = await client.query('SELECT 1 FROM payslips WHERE employee_id = $1 AND month = $2', [employeeId, day.slice(0, 7)]);
  if (rowCount) throw new HttpError(409, 'La fiche de paie de ce mois est déjà validée.');
}

/** Verrouille la personne, comme la validation d'une fiche de paie, puis lit l'état à jour de la demande. */
async function lockRequest(client: pg.PoolClient, id: string): Promise<Request> {
  await client.query('SELECT 1 FROM employees WHERE id = (SELECT employee_id FROM overtime_requests WHERE id = $1) FOR UPDATE', [id]);
  const { rows } = await client.query<Request>(
    `SELECT o.employee_id AS "employeeId", e.manager_id AS "managerId", o.day, o.minutes, o.status
       FROM overtime_requests o JOIN employees e ON e.id = o.employee_id WHERE o.id = $1`, [id],
  );
  if (!rows[0]) throw new HttpError(404, 'Demande introuvable.');
  return rows[0];
}

/** Équipe dont le compte traite les heures : la sienne aussi pour un administrateur sans responsable. */
function teamFilter(account: Account, n: number): string {
  return account.role === 'admin_rh' && !account.managerId ? visible(account, n) : `${visible(account, n)} AND e.id <> $${n}`;
}

export function overtimeRouter(pool: pg.Pool): Router {
  const router = Router();
  const auth = requireAuth(pool);
  const lead = requireAuth(pool, 'admin_rh', 'manager');

  /** `scope=miennes` : les miennes. `scope=equipe` : celles que je traite. Avec le réglage de la paie. */
  router.get('/', auth, async (req, res) => {
    const query = z.object({ scope: z.enum(['miennes', 'equipe']).default('miennes'), month }).parse(req.query);
    const account = req.account!;
    if (query.scope === 'equipe' && account.role === 'employe') throw new HttpError(403, 'Accès non autorisé.');
    const where = query.scope === 'miennes' ? 'e.id = $1' : teamFilter(account, 1);
    const [settings, { rows }] = await Promise.all([loadSettings(pool), pool.query(
      `SELECT o.id, o.employee_id AS "employeeId", e.first_name || ' ' || e.last_name AS employee, e.manager_id AS "managerId",
              o.day, o.minutes, o.reason, o.status, o.decision_comment AS "decisionComment",
              d.first_name || ' ' || d.last_name AS "decidedBy",
              EXISTS (SELECT 1 FROM payslips p WHERE p.employee_id = o.employee_id AND p.month = $2) AS locked
         FROM overtime_requests o JOIN employees e ON e.id = o.employee_id
         LEFT JOIN employees d ON d.id = o.decided_by
        WHERE ${where} AND o.day >= ($2 || '-01')::date AND o.day < ($2 || '-01')::date + interval '1 month'
        ORDER BY (o.status = 'en_attente') DESC, o.day DESC, e.last_name LIMIT 500`,
      [account.id, query.month],
    )]);
    res.json({
      approval: settings.overtimeApproval,
      items: rows.map(({ managerId, locked, ...o }) => {
        const decider = canDecide(account, { id: o.employeeId, managerId });
        return {
          ...o,
          canDecide: o.status === 'en_attente' && decider && !locked,
          canCancel: !locked && ((o.status === 'en_attente' && o.employeeId === account.id) || (decider && o.status === 'approuve')),
        };
      }),
    });
  });

  /** Dépassements relevés par les présences du mois, sans demande en cours ni acceptée. */
  router.get('/detected', lead, async (req, res) => {
    const query = z.object({ month }).parse(req.query);
    const account = req.account!;
    const first = `${query.month}-01`;
    const [settings, attendance, holidays] = await Promise.all([
      loadSettings(pool),
      pool.query(
        `SELECT a.employee_id AS "employeeId", e.first_name || ' ' || e.last_name AS employee, a.day,
                to_char(a.check_in, 'HH24:MI') AS "checkIn", to_char(a.check_out, 'HH24:MI') AS "checkOut", a.worked_minutes AS worked
           FROM attendance a JOIN employees e ON e.id = a.employee_id
          WHERE ${teamFilter(account, 1)} AND a.status <> 'absent'
            AND a.day >= $2::date AND a.day < $2::date + interval '1 month'
            AND NOT EXISTS (SELECT 1 FROM overtime_requests o WHERE o.employee_id = a.employee_id AND o.day = a.day
                             AND o.status IN ('en_attente', 'approuve'))
            AND NOT EXISTS (SELECT 1 FROM payslips p WHERE p.employee_id = a.employee_id AND p.month = $3)
          ORDER BY a.day DESC, e.last_name`,
        [account.id, first, query.month],
      ),
      pool.query<{ day: string }>(`SELECT day FROM holidays WHERE day >= $1::date AND day < $1::date + interval '1 month'`, [first]),
    ]);
    const off = new Set(holidays.rows.map((h) => h.day));
    res.json(attendance.rows.flatMap((a) => {
      const kind = dayKind(a.day, off);
      const minutes = extraMinutes(a, kind, settings);
      return minutes ? [{ employeeId: a.employeeId, employee: a.employee, day: a.day, kind, minutes }] : [];
    }));
  });

  router.post('/', auth, async (req, res) => {
    const data = createSchema.parse(req.body);
    const account = req.account!;
    const employeeId = data.employeeId ?? account.id;
    if (data.day > now().day) throw new HttpError(400, 'Ce jour est à venir.');
    const id = await transaction(pool, async (client) => {
      const { rows: [owner] } = await client.query<{ id: string; managerId: string | null }>(
        'SELECT id, manager_id AS "managerId" FROM employees WHERE id = $1 FOR UPDATE', [employeeId],
      );
      if (!owner) throw new HttpError(404, 'Employé introuvable.');
      const forOther = employeeId !== account.id;
      if (forOther && !canDecide(account, owner)) throw new HttpError(403, 'Accès non autorisé.');
      await checkOpen(client, employeeId, data.day);
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO overtime_requests (employee_id, day, minutes, reason, status, decided_by, decided_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [employeeId, data.day, data.minutes, data.reason, forOther ? 'approuve' : 'en_attente',
          forOther ? account.id : null, forOther ? new Date() : null],
      ).catch((error) => {
        if (error?.code === '23505') throw new HttpError(409, 'Des heures sont déjà déclarées pour ce jour.');
        throw error;
      });
      const details = { day: data.day, minutes: data.minutes };
      if (forOther) await notifyDecision(client, 'heures', rows[0]!.id, employeeId, account.id, 'approuve', details);
      else await notifyRequest(client, 'heures', rows[0]!.id, employeeId, account.id, details);
      return rows[0]!.id;
    });
    res.status(201).json({ id });
  });

  router.post('/:id/decision', lead, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const { decision, comment } = decisionSchema.parse(req.body);
    await transaction(pool, async (client) => {
      const o = await lockRequest(client, id);
      if (!canDecide(req.account!, { id: o.employeeId, managerId: o.managerId })) {
        throw new HttpError(403, 'Vous ne pouvez pas traiter votre propre demande.');
      }
      if (o.status !== 'en_attente') throw new HttpError(409, 'Cette demande a déjà été traitée.');
      await checkOpen(client, o.employeeId, o.day);
      await client.query(
        'UPDATE overtime_requests SET status = $2, decision_comment = $3, decided_by = $4, decided_at = now() WHERE id = $1',
        [id, decision, comment, req.account!.id],
      );
      await notifyDecision(client, 'heures', id, o.employeeId, req.account!.id, decision, { day: o.day, minutes: o.minutes });
    });
    res.status(204).end();
  });

  /** La personne retire sa demande en attente ; qui la valide annule aussi un accord, tant que la fiche n'est pas validée. */
  router.post('/:id/cancel', auth, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const account = req.account!;
    await transaction(pool, async (client) => {
      const o = await lockRequest(client, id);
      const decider = canDecide(account, { id: o.employeeId, managerId: o.managerId });
      if (!decider && o.employeeId !== account.id) throw new HttpError(404, 'Demande introuvable.');
      const own = o.status === 'en_attente' && o.employeeId === account.id;
      if (!own && !(decider && o.status === 'approuve')) throw new HttpError(409, 'Cette demande ne peut plus être annulée.');
      await checkOpen(client, o.employeeId, o.day);
      await client.query(`UPDATE overtime_requests SET status = 'annule' WHERE id = $1`, [id]);
      await notifyDecision(client, 'heures', id, o.employeeId, account.id, 'annule', { day: o.day, minutes: o.minutes });
    });
    res.status(204).end();
  });

  return router;
}
