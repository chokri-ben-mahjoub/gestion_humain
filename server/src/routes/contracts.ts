import { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { requireAuth, visible, type Account } from '../auth.js';
import { checkDocument, renderContract } from '../contracts/pdf.js';
import { now } from '../clock.js';
import {
  contractSettingsSchema, DEFAULT_TEMPLATES, loadContractSettings, VARIABLES,
} from '../contracts/templates.js';
import { transaction } from '../db/pool.js';
import { HttpError } from '../errors.js';
import { loadSettings } from '../payroll/settings.js';
import { contractType, isoDate, optionalDate, optionalText, uuid } from '../validation.js';

/** Une échéance est annoncée ce nombre de jours à l'avance. */
const NOTICE_DAYS = 30;

/** Champ numérique facultatif : vide, il n'a pas de valeur. */
const optionalNumber = (schema: z.ZodType<number>) =>
  z.union([z.literal('').transform(() => null), z.null(), schema]).optional().transform((v) => v ?? null);

const contractSchema = z.object({
  type: contractType,
  startDate: isoDate,
  endDate: optionalDate,
  trialEnd: optionalDate,
  note: optionalText,
  /** Champs du contrat à signer. */
  reason: z.union([z.enum(['surcroit', 'remplacement', 'saisonnier'], 'Motif invalide.'), z.literal('')]).nullish()
    .transform((v) => v || null),
  reasonDetail: optionalText,
  jobTitle: optionalText,
  salary: optionalNumber(z.coerce.number('Montant invalide.').min(0, 'Montant invalide.').max(100_000_000)),
  workplace: optionalText,
  weeklyHours: optionalNumber(z.coerce.number('Heures invalides.').positive('Heures invalides.').max(48, 'Heures invalides.')),
  clauses: z.string().trim().max(3000).nullish().transform((v) => v || null),
// Le motif ne concerne que le CDD.
}).transform((c) => (c.type === 'cdd' ? c : { ...c, reason: null, reasonDetail: null }));

type ContractInput = z.infer<typeof contractSchema>;
const COLUMNS = ['type', 'start_date', 'end_date', 'trial_end', 'note', 'reason', 'reason_detail', 'job_title', 'salary',
  'workplace', 'weekly_hours', 'clauses'];
const values = (c: ContractInput) => [c.type, c.startDate, c.endDate, c.trialEnd, c.note, c.reason, c.reasonDetail, c.jobTitle,
  c.salary, c.workplace, c.weeklyHours, c.clauses];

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

  /** Signataire, modèles modifiés, modèles d'origine et mots utilisables. */
  router.get('/settings', admin, async (_req, res) => {
    res.json({ settings: await loadContractSettings(pool), defaults: DEFAULT_TEMPLATES, variables: VARIABLES });
  });

  router.put('/settings', admin, async (req, res) => {
    const data = contractSettingsSchema.parse(req.body);
    await pool.query(
      'INSERT INTO contract_settings (data) VALUES ($1) ON CONFLICT (id) DO UPDATE SET data = excluded.data',
      [JSON.stringify(data)],
    );
    res.status(204).end();
  });

  /** Modèle enregistré, rempli avec un exemple. */
  router.get('/settings/:type/pdf', admin, async (req, res) => {
    const type = contractType.parse(req.params.type);
    const [{ company, currency }, settings] = await Promise.all([loadSettings(pool), loadContractSettings(pool)]);
    const pdf = await renderContract({
      company, currency, type, startDate: '2027-01-01', endDate: type === 'cdi' ? null : '2027-12-31',
      employee: { name: 'Exemple Exemple', birthDate: null, nationalId: null, address: null, socialSecurity: null },
      trialEnd: type === 'cdi' ? '2027-06-30' : null, reason: type === 'cdd' ? 'surcroit' : null, reasonDetail: null,
      jobTitle: 'Exemple de poste', salary: null, workplace: null, weeklyHours: 40, clauses: null, annualLeaveDays: 24,
    }, settings);
    res.attachment(`modele-${type}.pdf`).type('pdf').send(pdf);
  });

  /** Contrats et départ d'une personne : pour elle-même et les RH. */
  router.get('/employee/:id', requireAuth(pool), async (req, res) => {
    const id = uuid.parse(req.params.id);
    if (req.account!.role !== 'admin_rh' && id !== req.account!.id) throw new HttpError(404, 'Employé introuvable.');
    const [person, contracts] = await Promise.all([
      pool.query('SELECT departure_date AS date, departure_reason AS reason FROM employees WHERE id = $1', [id]),
      pool.query(
        `SELECT id, type, start_date AS "startDate", end_date AS "endDate", trial_end AS "trialEnd", note,
                reason, reason_detail AS "reasonDetail", job_title AS "jobTitle", salary::float8 AS salary, workplace,
                weekly_hours::float8 AS "weeklyHours", clauses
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
        `INSERT INTO contracts (employee_id, ${COLUMNS.join(', ')})
         VALUES ($1, ${COLUMNS.map((_, i) => `$${i + 2}`).join(', ')}) RETURNING id`,
        [employeeId, ...values(c)],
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

  /** Contrat à imprimer et à signer. Pour un contrat passé, le poste et le salaire d'aujourd'hui ne sont pas repris. */
  router.get('/:id/pdf', admin, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const { rows } = await pool.query(
      `SELECT c.type, c.start_date AS "startDate", c.end_date AS "endDate", c.trial_end AS "trialEnd", c.reason,
              c.reason_detail AS "reasonDetail", c.workplace, c.weekly_hours::float8 AS "weeklyHours", c.clauses,
              coalesce(c.job_title, CASE WHEN x.open THEN e.job_title END) AS "jobTitle",
              coalesce(c.salary, CASE WHEN x.open THEN e.salary END)::float8 AS salary,
              e.annual_leave_days AS "annualLeaveDays", e.matricule, e.first_name || ' ' || e.last_name AS name,
              e.birth_date AS "birthDate", e.national_id AS "nationalId", e.address, e.social_security AS "socialSecurity"
         FROM contracts c JOIN employees e ON e.id = c.employee_id
         CROSS JOIN LATERAL (SELECT c.end_date IS NULL OR c.end_date >= $2::date AS open) x
        WHERE c.id = $1`, [id, now().day],
    );
    if (!rows[0]) throw new HttpError(404, 'Contrat introuvable.');
    const { matricule, name, birthDate, nationalId, address, socialSecurity, ...contract } = rows[0];
    checkDocument(contract);
    const [{ company, currency }, settings] = await Promise.all([loadSettings(pool), loadContractSettings(pool)]);
    const pdf = await renderContract({
      ...contract, company, currency, employee: { name, birthDate, nationalId, address, socialSecurity },
    }, settings);
    res.attachment(`contrat-${contract.type}-${matricule}.pdf`).type('pdf').send(pdf);
  });

  router.put('/:id', admin, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const c = contractSchema.parse(req.body);
    checkContract(c);
    const { rowCount } = await pool.query(
      `UPDATE contracts SET ${COLUMNS.map((name, i) => `${name} = $${i + 2}`).join(', ')} WHERE id = $1`,
      [id, ...values(c)],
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
