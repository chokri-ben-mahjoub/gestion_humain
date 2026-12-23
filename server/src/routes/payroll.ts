import { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { requireAuth } from '../auth.js';
import { now } from '../clock.js';
import { transaction } from '../db/pool.js';
import { HttpError } from '../errors.js';
import { computePayslip } from '../payroll/compute.js';
import { renderPayslip, type Sheet } from '../payroll/pdf.js';
import { loadSettings, settingsSchema } from '../payroll/settings.js';
import { month, uuid } from '../validation.js';

const amount = z.coerce.number('Montant invalide.').min(0, 'Montant invalide.').max(100_000_000);
const itemSchema = z.object({
  employeeId: uuid,
  /** Vide : appliquée chaque mois. */
  month: z.union([month, z.literal('')]).nullish().transform((v) => v || null),
  kind: z.enum(['prime', 'retenue'], 'Type invalide.'),
  label: z.string().trim().min(2, 'Libellé requis.').max(80),
  amount: amount.positive('Le montant doit être positif.'),
  taxable: z.boolean().default(true),
});

interface Draft extends Sheet {
  employeeId: string;
  validated: boolean;
  /** Vrai quand aucun salaire de base n'est défini : rien à payer ni à valider. */
  noSalary: boolean;
}

/**
 * Fiches d'un mois : la copie figée si elle est validée, sinon le calcul à partir des données actuelles.
 * Sans `employeeId`, toutes les personnes concernées par le mois.
 */
async function sheets(db: pg.Pool | pg.PoolClient, period: string, employeeId: string | null = null): Promise<Draft[]> {
  const first = `${period}-01`;
  const settings = await loadSettings(db);
  const { rows: people } = await db.query(
    `SELECT e.id, e.matricule, e.first_name || ' ' || e.last_name AS name, e.job_title AS "jobTitle",
            d.name AS department, e.hire_date AS "hireDate",
            e.departure_date AS "departureDate", e.national_id AS "nationalId",
            e.social_security AS "socialSecurity", e.marital_status = 'marie' AS married, e.children,
            e.salary::float8 AS "baseSalary", p.data AS saved
       FROM employees e
       LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN payslips p ON p.employee_id = e.id AND p.month = $1
      WHERE ($2::uuid IS NULL OR e.id = $2)
        AND (p.data IS NOT NULL OR (e.hire_date < $3::date + interval '1 month'
              AND (e.departure_date IS NULL OR e.departure_date >= $3::date)
              AND (e.is_active OR e.departure_date IS NOT NULL OR EXISTS (
              SELECT 1 FROM attendance a WHERE a.employee_id = e.id
                 AND a.day >= $3::date AND a.day < $3::date + interval '1 month'))))
      ORDER BY e.last_name, e.first_name`,
    [period, employeeId, first],
  );
  const attendance = await db.query(
    `SELECT employee_id AS "employeeId", day, status, to_char(check_in, 'HH24:MI') AS "checkIn",
            to_char(check_out, 'HH24:MI') AS "checkOut"
       FROM attendance WHERE day >= $1::date AND day < $1::date + interval '1 month'
        AND ($2::uuid IS NULL OR employee_id = $2)`,
    [first, employeeId],
  );
  const leaves = await db.query(
    `SELECT employee_id AS "employeeId", type, start_date AS "startDate", end_date AS "endDate"
       FROM leave_requests WHERE status = 'approuve' AND ($2::uuid IS NULL OR employee_id = $2)
        AND daterange(start_date, end_date, '[]') && daterange($1::date, ($1::date + interval '1 month')::date, '[)')`,
    [first, employeeId],
  );
  const items = await db.query(
    `SELECT employee_id AS "employeeId", kind, label, amount::float8 AS amount, taxable
       FROM payroll_items WHERE (month = $1 OR month IS NULL) AND ($2::uuid IS NULL OR employee_id = $2)
      ORDER BY label`,
    [period, employeeId],
  );
  const holidays = await db.query<{ day: string }>(
    `SELECT day FROM holidays WHERE day >= $1::date AND day < $1::date + interval '1 month'`, [first],
  );
  const of = <T extends { employeeId: string }>(rows: T[], id: string) => rows.filter((r) => r.employeeId === id);
  const today = now().day;

  return people.map((p) => {
    if (p.saved) return { ...(p.saved as Sheet), employeeId: p.id, validated: true, noSalary: false };
    const { id, saved, married, children, baseSalary, ...employee } = p;
    return {
      employeeId: id,
      validated: false,
      noSalary: baseSalary === null,
      company: settings.company,
      employee,
      payslip: computePayslip({
        month: period, today, baseSalary: baseSalary ?? 0, hireDate: employee.hireDate,
        departureDate: employee.departureDate, married: !!married, children,
        attendance: of(attendance.rows, id), leaves: of(leaves.rows, id), items: of(items.rows, id),
        holidays: holidays.rows.map((h) => h.day),
      }, settings),
    };
  });
}

export function payrollRouter(pool: pg.Pool): Router {
  const router = Router();
  const admin = requireAuth(pool, 'admin_rh');
  const params = z.object({ employeeId: uuid, month });

  router.get('/settings', admin, async (_req, res) => {
    res.json(await loadSettings(pool));
  });

  router.put('/settings', admin, async (req, res) => {
    const data = settingsSchema.parse(req.body);
    await pool.query(
      'INSERT INTO payroll_settings (data) VALUES ($1) ON CONFLICT (id) DO UPDATE SET data = excluded.data',
      [JSON.stringify(data)],
    );
    res.status(204).end();
  });

  /** La paie du mois, une ligne par personne. */
  router.get('/', admin, async (req, res) => {
    const period = month.parse(req.query.month ?? now().day.slice(0, 7));
    const rows = await sheets(pool, period);
    res.json(rows.map((s) => ({
      employeeId: s.employeeId, employee: s.employee.name, jobTitle: s.employee.jobTitle, validated: s.validated,
      noSalary: s.noSalary, net: s.payslip.net, currency: s.payslip.currency,
    })));
  });

  /** Mes fiches validées. */
  router.get('/me', requireAuth(pool), async (req, res) => {
    const { rows } = await pool.query(
      `SELECT month, (data->'payslip'->>'net')::float8 AS net, data->'payslip'->>'currency' AS currency
         FROM payslips WHERE employee_id = $1 ORDER BY month DESC`,
      [req.account!.id],
    );
    res.json(rows);
  });

  router.put('/salary/:employeeId', admin, async (req, res) => {
    const id = uuid.parse(req.params.employeeId);
    const { baseSalary } = z.object({ baseSalary: amount }).parse(req.body);
    const { rowCount } = await pool.query('UPDATE employees SET salary = $2 WHERE id = $1', [id, baseSalary]);
    if (!rowCount) throw new HttpError(404, 'Employé introuvable.');
    res.status(204).end();
  });

  const assertOpen = async (db: pg.Pool, employeeId: string, period: string | null) => {
    if (!period) return;
    const { rowCount } = await db.query(
      'SELECT 1 FROM payslips WHERE employee_id = $1 AND month = $2', [employeeId, period],
    );
    if (rowCount) throw new HttpError(409, 'La fiche de ce mois est validée : annulez d’abord la validation.');
  };

  router.post('/items', admin, async (req, res) => {
    const d = itemSchema.parse(req.body);
    await assertOpen(pool, d.employeeId, d.month);
    const { rows } = await pool.query(
      `INSERT INTO payroll_items (employee_id, month, kind, label, amount, taxable)
       SELECT id, $2, $3, $4, $5, $6 FROM employees WHERE id = $1 RETURNING id`,
      [d.employeeId, d.month, d.kind, d.label, d.amount, d.kind === 'prime' && d.taxable],
    );
    if (!rows[0]) throw new HttpError(404, 'Employé introuvable.');
    res.status(201).json({ id: rows[0].id });
  });

  router.delete('/items/:id', admin, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const { rows } = await pool.query(
      'SELECT employee_id AS "employeeId", month FROM payroll_items WHERE id = $1', [id],
    );
    if (!rows[0]) throw new HttpError(404, 'Ligne introuvable.');
    await assertOpen(pool, rows[0].employeeId, rows[0].month);
    await pool.query('DELETE FROM payroll_items WHERE id = $1', [id]);
    res.status(204).end();
  });

  /** Détail d'une fiche avec ce qu'il faut pour la corriger. */
  router.get('/:employeeId/:month', admin, async (req, res) => {
    const p = params.parse(req.params);
    const [sheet] = await sheets(pool, p.month, p.employeeId);
    if (!sheet) throw new HttpError(404, 'Aucune paie pour cette personne ce mois-là.');
    const [items, salary] = await Promise.all([
      pool.query(
        `SELECT id, month, kind, label, amount::float8 AS amount, taxable FROM payroll_items
          WHERE employee_id = $1 AND (month = $2 OR month IS NULL) ORDER BY kind, label`,
        [p.employeeId, p.month],
      ),
      pool.query('SELECT salary::float8 AS "baseSalary" FROM employees WHERE id = $1', [p.employeeId]),
    ]);
    res.json({ ...sheet, items: items.rows, baseSalary: salary.rows[0].baseSalary });
  });

  router.post('/:employeeId/:month/validate', admin, async (req, res) => {
    const p = params.parse(req.params);
    if (p.month > now().day.slice(0, 7)) throw new HttpError(400, 'Impossible de valider un mois à venir.');
    await transaction(pool, async (client) => {
      const [sheet] = await sheets(client, p.month, p.employeeId);
      if (!sheet) throw new HttpError(404, 'Aucune paie pour cette personne ce mois-là.');
      if (sheet.noSalary) throw new HttpError(400, 'Définissez d’abord le salaire de base.');
      const { company, employee, payslip } = sheet;
      const { rowCount } = await client.query(
        'INSERT INTO payslips (employee_id, month, data) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
        [p.employeeId, p.month, JSON.stringify({ company, employee, payslip })],
      );
      if (!rowCount) throw new HttpError(409, 'Cette fiche est déjà validée.');
    });
    res.status(204).end();
  });

  router.delete('/:employeeId/:month/validate', admin, async (req, res) => {
    const p = params.parse(req.params);
    const { rowCount } = await pool.query(
      'DELETE FROM payslips WHERE employee_id = $1 AND month = $2', [p.employeeId, p.month],
    );
    if (!rowCount) throw new HttpError(404, 'Cette fiche n’est pas validée.');
    res.status(204).end();
  });

  /** Les RH obtiennent aussi les brouillons ; chacun, ses fiches validées. */
  router.get('/:employeeId/:month/pdf', requireAuth(pool), async (req, res) => {
    const p = params.parse(req.params);
    const isAdmin = req.account!.role === 'admin_rh';
    const [sheet] = isAdmin || p.employeeId === req.account!.id ? await sheets(pool, p.month, p.employeeId) : [];
    if (!sheet || sheet.noSalary || (!isAdmin && !sheet.validated)) throw new HttpError(404, 'Fiche introuvable.');
    const pdf = await renderPayslip(sheet, !sheet.validated);
    res.attachment(`fiche-de-paie-${sheet.employee.matricule}-${p.month}.pdf`).type('pdf').send(pdf);
  });

  return router;
}
