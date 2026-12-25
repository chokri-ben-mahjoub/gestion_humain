import { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { requireAuth } from '../auth.js';
import { now } from '../clock.js';
import { transaction } from '../db/pool.js';
import { sendExcel, sheet, type Column } from '../excel.js';
import { HttpError } from '../errors.js';
import { clearNotifications, notifyPayslip, payslipSource } from '../notify.js';
import { accountingSheets } from '../payroll/accounting.js';
import { buildDeclaration, quarterMonths, renderDeclaration } from '../payroll/cnss.js';
import { computePayslip, type Line } from '../payroll/compute.js';
import { renderPayslip, renderPayslips, type Sheet } from '../payroll/pdf.js';
import { propose, renderReceipt, settlementItems, type Settlement } from '../payroll/settlement.js';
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

const quarter = z.string().regex(/^\d{4}-T[1-4]$/, 'Trimestre invalide.');

const settlementSchema = z.object({
  leaveDays: z.coerce.number('Nombre de jours invalide.').min(0, 'Nombre de jours invalide.').max(365, 'Nombre de jours invalide.'),
  noticeMonths: z.coerce.number('Préavis invalide.').min(0, 'Préavis invalide.').max(24, 'Préavis invalide.'),
  severance: amount,
  severanceTaxable: z.boolean(),
});

interface SettlementRow extends Settlement { employeeId: string; month: string }

async function settlements(db: pg.Pool | pg.PoolClient, employeeId: string | null, period: string | null): Promise<SettlementRow[]> {
  const { rows } = await db.query<SettlementRow>(
    `SELECT employee_id AS "employeeId", month, reason, leave_days::float8 AS "leaveDays", notice_months::float8 AS "noticeMonths",
            severance::float8 AS severance, severance_taxable AS "severanceTaxable"
       FROM settlements WHERE ($1::uuid IS NULL OR employee_id = $1) AND ($2::text IS NULL OR month = $2)`,
    [employeeId, period],
  );
  return rows;
}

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
            to_char(check_out, 'HH24:MI') AS "checkOut", worked_minutes AS worked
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
  const leaving = await settlements(db, employeeId, period);
  // Avec un solde de tout compte, tout le reste est dû. Le mois demandé n'est pas déduit du reste : sa fiche n'est pas encore validée.
  const loans = await db.query(
    `SELECT employee_id AS "employeeId", id, kind, (CASE WHEN leaving THEN remaining ELSE least(installment, remaining) END)::float8 AS due
       FROM (SELECT l.*, l.amount - coalesce((SELECT sum(r.amount) FROM loan_repayments r
                      WHERE r.loan_id = l.id AND r.month IS DISTINCT FROM $1), 0) AS remaining,
                    s.employee_id IS NOT NULL AS leaving
               FROM loans l LEFT JOIN settlements s ON s.employee_id = l.employee_id AND s.month = $1
              WHERE l.status = 'approuve' AND (l.first_month <= $1 OR s.employee_id IS NOT NULL) AND ($2::uuid IS NULL OR l.employee_id = $2)) x
      WHERE remaining > 0 ORDER BY created_at`,
    [period, employeeId],
  );
  // Une dépense attend la première fiche validée à partir de son mois.
  const expenses = await db.query(
    `SELECT employee_id AS "employeeId", id, category, day, amount::float8 AS amount
       FROM expenses WHERE status = 'approuve' AND paid_month IS NULL AND paid_on IS NULL
        AND day < $1::date + interval '1 month' AND ($2::uuid IS NULL OR employee_id = $2)
      ORDER BY day, created_at`,
    [first, employeeId],
  );
  // Heures validées du mois, si la paie ne paie qu'elles.
  const overtime = settings.overtimeApproval ? (await db.query<{ employeeId: string; day: string; minutes: number }>(
    `SELECT employee_id AS "employeeId", day, minutes FROM overtime_requests
      WHERE status = 'approuve' AND day >= $1::date AND day < $1::date + interval '1 month'
        AND ($2::uuid IS NULL OR employee_id = $2)`,
    [first, employeeId],
  )).rows : null;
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
        attendance: of(attendance.rows, id), leaves: of(leaves.rows, id),
        items: [...of(items.rows, id), ...of(leaving, id).flatMap((s) => settlementItems(s, baseSalary ?? 0, settings))],
        loans: of(loans.rows, id), expenses: of(expenses.rows, id),
        holidays: holidays.rows.map((h) => h.day),
        ...(overtime && { overtime: of(overtime, id) }),
      }, settings),
    };
  });
}

/** Fiche à valider avec les autres : salaire connu et pas de départ ce mois-là. */
const ready = (s: Draft) => !s.validated && !s.noSalary && s.employee.departureDate?.slice(0, 7) !== s.payslip.month;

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
      noSalary: s.noSalary, net: s.payslip.net, currency: s.payslip.currency, ready: ready(s),
      missingDays: s.payslip.counts.missingDays,
    })));
  });

  /** La paie du mois avec ses totaux ; les fiches sans salaire de base restent vides. */
  router.get('/export', admin, async (req, res) => {
    const period = month.parse(req.query.month);
    const rows = await sheets(pool, period);
    const currency = rows[0]?.payslip.currency ?? '';
    const money = (title: string, value: (s: Draft) => number): Column<Draft> => ({
      title: currency ? `${title} (${currency})` : title, width: 15, kind: 'money', value: (s) => (s.noSalary ? null : value(s)),
    });
    const sum = (lines: Line[] = []) => Math.round(lines.reduce((s, l) => s + l.amount, 0) * 1000) / 1000;
    await sendExcel(res, `paie-${period}.xlsx`, [sheet(`Paie ${period}`, [
      { title: 'Matricule', width: 12, value: (s) => s.employee.matricule },
      { title: 'Employé', width: 26, value: (s) => s.employee.name },
      { title: 'Poste', width: 24, value: (s) => s.employee.jobTitle },
      { title: 'Service', width: 18, value: (s) => s.employee.department },
      { title: 'État', width: 17, value: (s) => (s.validated ? 'Validée' : s.noSalary ? 'Salaire à définir' : 'Brouillon') },
      money('Salaire de base', (s) => s.payslip.base),
      money('Brut', (s) => s.payslip.gross),
      money('Cotisations', (s) => sum(s.payslip.contributions)),
      money('Impôts', (s) => sum(s.payslip.taxes)),
      money('Primes non imposables', (s) => sum(s.payslip.nonTaxable)),
      money('Retenues', (s) => sum(s.payslip.deductions)),
      money('Frais remboursés', (s) => sum(s.payslip.reimbursements)),
      money('Net à payer', (s) => s.payslip.net),
      money('Coût employeur', (s) => s.payslip.employerCost),
    ], rows, true)]);
  });

  /** Fiches validées du mois ; refuse un mois sans aucune. */
  const validatedSheets = async (period: string) => {
    const all = await sheets(pool, period);
    const done = all.filter((s) => s.validated);
    if (!done.length) throw new HttpError(404, 'Aucune fiche validée ce mois-là.');
    return { done, others: all.filter((s) => !s.validated) };
  };

  router.get('/bulletins', admin, async (req, res) => {
    const period = month.parse(req.query.month);
    const { done } = await validatedSheets(period);
    res.attachment(`fiches-de-paie-${period}.pdf`).type('pdf').send(await renderPayslips(done));
  });

  router.get('/comptable', admin, async (req, res) => {
    const period = month.parse(req.query.month);
    const { done, others } = await validatedSheets(period);
    await sendExcel(res, `dossier-comptable-${period}.xlsx`, accountingSheets(done, others.map((s) => ({
      matricule: s.employee.matricule, name: s.employee.name, state: s.noSalary ? 'Salaire à définir' : 'À valider',
    }))));
  });

  /** Déclaration CNSS du trimestre, faite des fiches validées ; les fiches encore à valider sont signalées. */
  const declaration = async (period: string) => {
    const months = quarterMonths(period);
    const current = now().day.slice(0, 7);
    const [settings, { rows }, drafts] = await Promise.all([
      loadSettings(pool),
      pool.query<{ employeeId: string; month: string; data: Sheet }>(
        'SELECT employee_id AS "employeeId", month, data FROM payslips WHERE month = ANY($1) ORDER BY month', [months],
      ),
      Promise.all(months.filter((m) => m <= current).map(async (m) => (await sheets(pool, m))
        .filter((s) => !s.validated && !s.noSalary).map((s) => ({ employeeId: s.employeeId, name: s.employee.name, month: m })))),
    ]);
    return buildDeclaration(period, settings.company, settings.currency,
      rows.map((r) => ({ employeeId: r.employeeId, month: r.month, sheet: r.data })), drafts.flat());
  };

  router.get('/cnss', admin, async (req, res) => {
    res.json(await declaration(quarter.parse(req.query.quarter)));
  });

  router.get('/cnss/export', admin, async (req, res) => {
    const d = await declaration(quarter.parse(req.query.quarter));
    const label = (m: string) => `${m.slice(5)}/${m.slice(0, 4)} (${d.currency})`;
    type Row = (typeof d.lines)[number];
    await sendExcel(res, `cnss-${d.quarter}.xlsx`, [
      sheet<Row>(`Salaires ${d.quarter}`, [
        { title: 'N° CNSS', width: 16, value: (l) => l.socialSecurity },
        { title: 'Nom et prénom', width: 28, value: (l) => l.name },
        { title: 'N° CIN', width: 12, value: (l) => l.nationalId },
        { title: 'Matricule', width: 12, value: (l) => l.matricule },
        ...d.months.map((m, i): Column<Row> => ({ title: label(m), width: 16, kind: 'money', value: (l) => l.months[i] })),
        { title: `Total (${d.currency})`, width: 16, kind: 'money', value: (l) => l.total },
      ], d.lines, true),
      sheet<(typeof d.contributions)[number]>('Cotisations', [
        { title: 'Cotisation', width: 28, value: (c) => c.label },
        { title: `Part salariale (${d.currency})`, width: 18, kind: 'money', value: (c) => c.employee },
        { title: `Part patronale (${d.currency})`, width: 18, kind: 'money', value: (c) => c.employer },
        { title: `Total (${d.currency})`, width: 16, kind: 'money', value: (c) => c.total },
      ], d.contributions, true),
    ]);
  });

  router.get('/cnss/pdf', admin, async (req, res) => {
    const d = await declaration(quarter.parse(req.query.quarter));
    res.attachment(`cnss-${d.quarter}.pdf`).type('application/pdf').send(await renderDeclaration(d));
  });

  /** Mes fiches validées. */
  router.get('/me', requireAuth(pool), async (req, res) => {
    const { rows } = await pool.query(
      `SELECT month, (data->'payslip'->>'net')::float8 AS net, data->'payslip'->>'currency' AS currency,
              EXISTS (SELECT 1 FROM settlements s WHERE s.employee_id = p.employee_id AND s.month = p.month) AS settlement
         FROM payslips p WHERE employee_id = $1 ORDER BY month DESC`,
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

  const assertOpen = async (db: pg.Pool | pg.PoolClient, employeeId: string, period: string | null) => {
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

  /** Départ, montants proposés et choix déjà enregistrés pour le solde de tout compte. */
  router.get('/settlement/:employeeId', admin, async (req, res) => {
    const id = uuid.parse(req.params.employeeId);
    const { rows } = await pool.query(
      `SELECT e.hire_date AS "hireDate", e.departure_date AS "departureDate", e.departure_reason AS reason,
              e.annual_leave_days AS "annualLeaveDays", coalesce(e.salary, 0)::float8 AS "baseSalary",
              coalesce((SELECT c.type FROM contracts c WHERE c.employee_id = e.id AND c.start_date <= e.departure_date
                         ORDER BY c.start_date DESC LIMIT 1), e.contract) AS contract
         FROM employees e WHERE e.id = $1 AND e.departure_date IS NOT NULL`, [id],
    );
    const person = rows[0];
    if (!person) throw new HttpError(404, 'Aucun départ enregistré pour cette personne.');
    const [settings, leaves, holidays, [saved]] = await Promise.all([
      loadSettings(pool),
      pool.query(
        `SELECT start_date AS "startDate", end_date AS "endDate" FROM leave_requests
          WHERE employee_id = $1 AND status = 'approuve' AND type = 'conge_paye'
            AND start_date <= $2 AND end_date >= date_trunc('year', $2::date)`, [id, person.departureDate],
      ),
      pool.query<{ day: string }>('SELECT day FROM holidays'),
      settlements(pool, id, null),
    ]);
    res.json({
      date: person.departureDate, reason: person.reason, currency: settings.currency,
      proposal: propose({ ...person, leaves: leaves.rows, holidays: new Set(holidays.rows.map((h) => h.day)) }, settings),
      saved: saved ?? null,
    });
  });

  router.put('/settlement/:employeeId', admin, async (req, res) => {
    const id = uuid.parse(req.params.employeeId);
    const d = settlementSchema.parse(req.body);
    await transaction(pool, async (client) => {
      // Même verrou que la validation et la modification du départ.
      const { rows } = await client.query(
        'SELECT departure_date AS date, departure_reason AS reason, salary FROM employees WHERE id = $1 FOR UPDATE', [id],
      );
      if (!rows[0]?.date) throw new HttpError(404, 'Aucun départ enregistré pour cette personne.');
      if (rows[0].salary === null) throw new HttpError(400, 'Définissez d’abord le salaire de base.');
      const period = rows[0].date.slice(0, 7);
      await assertOpen(client, id, period);
      await client.query(
        `INSERT INTO settlements (employee_id, month, reason, leave_days, notice_months, severance, severance_taxable)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (employee_id) DO UPDATE SET month = excluded.month, reason = excluded.reason, leave_days = excluded.leave_days,
           notice_months = excluded.notice_months, severance = excluded.severance, severance_taxable = excluded.severance_taxable`,
        [id, period, rows[0].reason, d.leaveDays, d.noticeMonths, d.severance, d.severanceTaxable],
      );
    });
    res.status(204).end();
  });

  router.delete('/settlement/:employeeId', admin, async (req, res) => {
    const id = uuid.parse(req.params.employeeId);
    await transaction(pool, async (client) => {
      await client.query('SELECT 1 FROM employees WHERE id = $1 FOR UPDATE', [id]);
      const [saved] = await settlements(client, id, null);
      if (!saved) throw new HttpError(404, 'Aucun solde de tout compte pour cette personne.');
      await assertOpen(client, id, saved.month);
      await client.query('DELETE FROM settlements WHERE employee_id = $1', [id]);
    });
    res.status(204).end();
  });

  /** Reçu à signer : pour les RH et la personne, une fois la dernière fiche validée. */
  router.get('/settlement/:employeeId/pdf', requireAuth(pool), async (req, res) => {
    const id = uuid.parse(req.params.employeeId);
    const allowed = req.account!.role === 'admin_rh' || id === req.account!.id;
    const [saved] = allowed ? await settlements(pool, id, null) : [];
    const [sheet] = saved ? await sheets(pool, saved.month, id) : [];
    if (!saved || !sheet?.validated) throw new HttpError(404, 'Le reçu est disponible après la validation de la dernière fiche.');
    const pdf = await renderReceipt(sheet, saved.reason);
    res.attachment(`solde-de-tout-compte-${sheet.employee.matricule}.pdf`).type('pdf').send(pdf);
  });

  /** Détail d'une fiche avec ce qu'il faut pour la corriger. */
  router.get('/:employeeId/:month', admin, async (req, res) => {
    const p = params.parse(req.params);
    const [sheet] = await sheets(pool, p.month, p.employeeId);
    if (!sheet) throw new HttpError(404, 'Aucune paie pour cette personne ce mois-là.');
    const [items, salary, debt] = await Promise.all([
      pool.query(
        `SELECT id, month, kind, label, amount::float8 AS amount, taxable FROM payroll_items
          WHERE employee_id = $1 AND (month = $2 OR month IS NULL) ORDER BY kind, label`,
        [p.employeeId, p.month],
      ),
      pool.query('SELECT salary::float8 AS "baseSalary" FROM employees WHERE id = $1', [p.employeeId]),
      pool.query(
        `SELECT coalesce(sum(l.amount - coalesce((SELECT sum(r.amount) FROM loan_repayments r WHERE r.loan_id = l.id), 0)), 0)::float8
                  AS remaining
           FROM loans l WHERE l.employee_id = $1 AND l.status = 'approuve'`, [p.employeeId],
      ),
    ]);
    // Reste dû une fois cette fiche payée ; une fiche validée est déjà comptée.
    const planned = sheet.validated ? 0 : sheet.payslip.repayments.reduce((sum, r) => sum + r.amount, 0);
    res.json({
      ...sheet, items: items.rows, baseSalary: salary.rows[0].baseSalary,
      loanBalance: Math.round((debt.rows[0].remaining - planned) * 1000) / 1000,
      lastPayslip: sheet.employee.departureDate?.slice(0, 7) === p.month,
    });
  });

  /** Fige la fiche, ses remboursements et ses frais, puis prévient la personne. */
  const validate = async (client: pg.PoolClient, employeeId: string, period: string) => {
    // Verrou sur la fiche : deux mois validés ensemble ne remboursent pas deux fois le même reste.
    await client.query('SELECT 1 FROM employees WHERE id = $1 FOR UPDATE', [employeeId]);
    const [sheet] = await sheets(client, period, employeeId);
    if (!sheet) throw new HttpError(404, 'Aucune paie pour cette personne ce mois-là.');
    if (sheet.noSalary) throw new HttpError(400, 'Définissez d’abord le salaire de base.');
    const { company, employee, payslip } = sheet;
    const { rowCount } = await client.query(
      'INSERT INTO payslips (employee_id, month, data) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
      [employeeId, period, JSON.stringify({ company, employee, payslip })],
    );
    if (!rowCount) throw new HttpError(409, 'Cette fiche est déjà validée.');
    for (const r of payslip.repayments) {
      await client.query('INSERT INTO loan_repayments (loan_id, month, amount) VALUES ($1, $2, $3)', [r.loanId, period, r.amount]);
    }
    await client.query('UPDATE expenses SET paid_month = $2 WHERE id = ANY($1)',
      [(payslip.reimbursements ?? []).map((r) => r.expenseId), period]);
    await notifyPayslip(client, employeeId, period);
  };

  /**
   * Valide toutes les fiches prêtes du mois, chacune dans sa transaction. Les dernières fiches d'un départ restent
   * à valider une à une : leur solde de tout compte se prépare avant.
   */
  router.post('/validate', admin, async (req, res) => {
    const period = month.parse(req.body?.month);
    if (period > now().day.slice(0, 7)) throw new HttpError(400, 'Impossible de valider un mois à venir.');
    let validated = 0;
    for (const s of (await sheets(pool, period)).filter(ready)) {
      try {
        await transaction(pool, (client) => validate(client, s.employeeId, period));
        validated++;
      } catch (error) {
        // Validée ou modifiée entre-temps par quelqu'un d'autre : les suivantes continuent.
        if (!(error instanceof HttpError)) throw error;
      }
    }
    res.json({ validated });
  });

  router.post('/:employeeId/:month/validate', admin, async (req, res) => {
    const p = params.parse(req.params);
    if (p.month > now().day.slice(0, 7)) throw new HttpError(400, 'Impossible de valider un mois à venir.');
    await transaction(pool, (client) => validate(client, p.employeeId, p.month));
    res.status(204).end();
  });

  router.delete('/:employeeId/:month/validate', admin, async (req, res) => {
    const p = params.parse(req.params);
    await transaction(pool, async (client) => {
      await client.query('SELECT 1 FROM employees WHERE id = $1 FOR UPDATE', [p.employeeId]);
      const { rowCount } = await client.query(
        'DELETE FROM payslips WHERE employee_id = $1 AND month = $2', [p.employeeId, p.month],
      );
      if (!rowCount) throw new HttpError(404, 'Cette fiche n’est pas validée.');
      await clearNotifications(client, payslipSource(p.employeeId, p.month));
      await client.query('UPDATE expenses SET paid_month = NULL WHERE employee_id = $1 AND paid_month = $2',
        [p.employeeId, p.month]);
      // Les mensualités de ce mois redeviennent dues.
      await client.query(
        'DELETE FROM loan_repayments WHERE month = $2 AND loan_id IN (SELECT id FROM loans WHERE employee_id = $1)',
        [p.employeeId, p.month],
      );
    });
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
