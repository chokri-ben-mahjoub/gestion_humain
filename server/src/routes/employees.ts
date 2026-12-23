import { randomInt } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Router, type Request } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { page, requireAuth, visible, type Account } from '../auth.js';
import { CONTRACTS, MARITAL, ROLES, sendExcel, sheet, type Column } from '../excel.js';
import { HttpError } from '../errors.js';
import { now } from '../clock.js';
import { transaction } from '../db/pool.js';
import { record, recordChanges, snapshot } from '../history.js';
import { checkContract } from './contracts.js';
import { applyRights, checkOwnRights, role } from './users.js';
import { contractType, email, isoDate, newPassword, optionalDate, optionalId, optionalText, personName, uuid } from '../validation.js';

const schema = z.object({
  firstName: personName,
  lastName: personName,
  email,
  phone: optionalText,
  jobTitle: z.string().trim().min(2, 'Poste requis.').max(80),
  departmentId: optionalId,
  managerId: optionalId,
  role,
  // Premier contrat, à la création seulement ; la suite passe par /api/contracts.
  contract: contractType.default('cdi'),
  contractEnd: optionalDate,
  trialEnd: optionalDate,
  hireDate: isoDate,
  annualLeaveDays: z.coerce.number().int().min(0).max(60, 'Solde annuel : 60 jours au maximum.'),
  isActive: z.boolean().default(true),
  birthDate: optionalDate,
  address: optionalText,
  nationalId: optionalText,
  socialSecurity: optionalText,
  maritalStatus: z.enum(['celibataire', 'marie', 'divorce', 'veuf', ''], 'Situation familiale invalide.')
    .nullish().transform((v) => v || null),
  children: z.coerce.number().int().min(0).max(30).default(0),
  emergencyName: optionalText,
  emergencyPhone: optionalText,
  // Une saisie vide ne vaut pas zéro.
  salary: z.union([z.literal(''), z.coerce.number().min(0, 'Salaire invalide.').max(99_999_999)])
    .nullish().transform((v) => (v === '' || v == null ? null : v)),
});

/** Ce qu'une personne peut modifier elle-même sur sa fiche. */
const selfSchema = schema.pick({
  phone: true, address: true, birthDate: true, maritalStatus: true, children: true,
  emergencyName: true, emergencyPhone: true,
});

const photoSchema = z.object({
  photo: z.string().max(90_000, 'Photo trop lourde.')
    .regex(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/, 'Format d’image non accepté.')
    .nullable(),
});

/** Données personnelles : réservées aux RH et à la personne concernée. */
const PRIVATE = ['birthDate', 'address', 'nationalId', 'socialSecurity', 'maritalStatus', 'children',
  'emergencyName', 'emergencyPhone', 'salary'];

const FIELDS = `e.id, e.matricule, e.first_name AS "firstName", e.last_name AS "lastName", e.email, e.phone,
  e.job_title AS "jobTitle", e.department_id AS "departmentId", d.name AS department,
  e.manager_id AS "managerId", m.first_name || ' ' || m.last_name AS manager,
  e.role, coalesce(c.type, e.contract) AS contract, c.end_date AS "contractEnd",
  e.departure_date AS "departureDate", e.hire_date AS "hireDate", e.annual_leave_days AS "annualLeaveDays", e.is_active AS "isActive",
  e.birth_date AS "birthDate", e.address, e.national_id AS "nationalId", e.social_security AS "socialSecurity",
  e.marital_status AS "maritalStatus", e.children, e.emergency_name AS "emergencyName",
  e.emergency_phone AS "emergencyPhone", e.salary::float8 AS salary`;
const FROM = `FROM employees e
  LEFT JOIN departments d ON d.id = e.department_id
  LEFT JOIN employees m ON m.id = e.manager_id
  -- Contrat en cours : le dernier commencé, sinon le premier à venir.
  LEFT JOIN LATERAL (
    SELECT k.type, k.end_date FROM contracts k WHERE k.employee_id = e.id
     ORDER BY k.start_date <= current_date DESC, abs(k.start_date - current_date) LIMIT 1) c ON true`;

function redact(account: Account, row: Record<string, unknown>) {
  if (account.role === 'admin_rh' || row.id === account.id) return row;
  return Object.fromEntries(Object.entries(row).filter(([key]) => !PRIVATE.includes(key)));
}

type Row = Record<string, string | number | null>;
const text = (title: string, key: string, width = 18): Column<Row> => ({ title, width, value: (e) => e[key] });
const date = (title: string, key: string): Column<Row> => ({ title, width: 13, kind: 'date', value: (e) => e[key] });
const PUBLIC_COLUMNS: Column<Row>[] = [
  text('Matricule', 'matricule', 12), text('Nom', 'lastName'), text('Prénom', 'firstName'), text('E-mail', 'email', 30),
  text('Téléphone', 'phone'), text('Poste', 'jobTitle', 24), text('Service', 'department'), text('Responsable', 'manager', 24),
  { title: 'Rôle', width: 18, value: (e) => ROLES[e.role!] }, { title: 'Contrat', width: 11, value: (e) => CONTRACTS[e.contract!] },
  date('Fin de contrat', 'contractEnd'), date('Embauche', 'hireDate'), date('Départ', 'departureDate'),
  { title: 'Congés par an', width: 10, kind: 'number', value: (e) => e.annualLeaveDays },
  { title: 'Compte', width: 11, value: (e) => (e.isActive ? 'Actif' : 'Désactivé') },
];
const PRIVATE_COLUMNS: Column<Row>[] = [
  { title: 'Salaire mensuel brut', width: 14, kind: 'money', value: (e) => e.salary }, text('N° CIN', 'nationalId', 13),
  text('N° CNSS', 'socialSecurity', 15), date('Naissance', 'birthDate'),
  { title: 'Situation familiale', width: 14, value: (e) => e.maritalStatus && MARITAL[e.maritalStatus] },
  { title: 'Enfants', width: 9, kind: 'number', value: (e) => e.children }, text('Adresse', 'address', 32),
  text('Contact d’urgence', 'emergencyName', 22), text('Tél. d’urgence', 'emergencyPhone'),
];

/** Mot de passe provisoire sans caractères ambigus. */
function temporaryPassword(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({ length: 12 }, () => alphabet[randomInt(alphabet.length)]).join('');
}

export function employeesRouter(pool: pg.Pool): Router {
  const router = Router();

  /** Personnes visibles qui répondent aux filtres, sans les données que le compte ne peut pas voir. */
  async function search(req: Request) {
    const query = z.object({
      search: z.string().trim().max(100).default(''),
      department: optionalId,
      status: z.enum(['actifs', 'sortis', 'tous']).default('actifs'),
    }).parse(req.query);
    const params: unknown[] = [req.account!.id];
    const where = [visible(req.account!, 1)];
    if (query.search) {
      params.push(`%${query.search.replace(/[\\%_]/g, '\\$&')}%`);
      const p = `$${params.length}`;
      where.push(`(e.first_name || ' ' || e.last_name ILIKE ${p} OR e.last_name || ' ' || e.first_name ILIKE ${p}
        OR e.email ILIKE ${p} OR e.job_title ILIKE ${p} OR e.matricule ILIKE ${p})`);
    }
    if (query.department) {
      params.push(query.department);
      where.push(`e.department_id = $${params.length}`);
    }
    if (query.status !== 'tous') where.push(query.status === 'actifs' ? 'e.is_active' : 'NOT e.is_active');
    const { rows } = await pool.query(
      `SELECT ${FIELDS} ${FROM} WHERE ${where.join(' AND ')} ORDER BY e.last_name, e.first_name`, params,
    );
    return rows.map((row) => redact(req.account!, row));
  }

  router.get('/', page('employes'), requireAuth(pool, 'admin_rh', 'manager'), async (req, res) => {
    res.json(await search(req));
  });

  router.get('/export', page('employes'), requireAuth(pool, 'admin_rh', 'manager'), async (req, res) => {
    const columns = req.account!.role === 'admin_rh' ? [...PUBLIC_COLUMNS, ...PRIVATE_COLUMNS] : PUBLIC_COLUMNS;
    await sendExcel(res, `employes-${now().day}.xlsx`, [sheet('Employés', columns, (await search(req)) as Row[])]);
  });

  /** Photos des personnes visibles, chargées une seule fois par l'interface. */
  router.get('/photos', requireAuth(pool), async (req, res) => {
    const { rows } = await pool.query(
      `SELECT e.id, e.photo FROM employees e WHERE e.photo IS NOT NULL AND ${visible(req.account!, 1)}`,
      [req.account!.id],
    );
    res.json(Object.fromEntries(rows.map((r) => [r.id, r.photo])));
  });

  router.put('/me/profile', requireAuth(pool), async (req, res) => {
    const d = selfSchema.parse(req.body);
    await pool.query(
      `UPDATE employees SET phone = $2, address = $3, birth_date = $4, marital_status = $5, children = $6,
              emergency_name = $7, emergency_phone = $8 WHERE id = $1`,
      [req.account!.id, d.phone, d.address, d.birthDate, d.maritalStatus, d.children, d.emergencyName, d.emergencyPhone],
    );
    res.status(204).end();
  });

  router.put('/:id/photo', requireAuth(pool), async (req, res) => {
    const id = uuid.parse(req.params.id);
    if (req.account!.role !== 'admin_rh' && id !== req.account!.id) throw new HttpError(403, 'Accès non autorisé.');
    const { photo } = photoSchema.parse(req.body);
    const { rowCount } = await pool.query('UPDATE employees SET photo = $2 WHERE id = $1', [id, photo]);
    if (!rowCount) throw new HttpError(404, 'Employé introuvable.');
    res.status(204).end();
  });

  /** Personnes pouvant être désignées comme responsable. */
  router.get('/managers', requireAuth(pool, 'admin_rh'), async (_req, res) => {
    const { rows } = await pool.query(
      `SELECT id, first_name || ' ' || last_name AS name FROM employees
        WHERE is_active AND role <> 'employe' ORDER BY last_name, first_name`,
    );
    res.json(rows);
  });

  router.get('/:id', requireAuth(pool), async (req, res) => {
    const { rows } = await pool.query(
      `SELECT ${FIELDS} ${FROM} WHERE e.id = $2 AND ${visible(req.account!, 1)}`,
      [req.account!.id, uuid.parse(req.params.id)],
    );
    if (!rows[0]) throw new HttpError(404, 'Employé introuvable.');
    res.json(redact(req.account!, rows[0]));
  });

  const values = (d: z.infer<typeof schema>) => [
    d.firstName, d.lastName, d.email.toLowerCase(), d.phone, d.jobTitle, d.departmentId, d.managerId,
    d.role, d.hireDate, d.annualLeaveDays, d.isActive, d.birthDate, d.address, d.nationalId,
    d.socialSecurity, d.maritalStatus, d.children, d.emergencyName, d.emergencyPhone, d.salary,
  ];

  async function checkManager(client: pg.PoolClient, managerId: string | null, selfId?: string) {
    if (!managerId) return;
    const { rows } = await client.query('SELECT role, is_active FROM employees WHERE id = $1', [managerId]);
    if (!rows[0]?.is_active || rows[0].role === 'employe') throw new HttpError(400, 'Responsable invalide.');
    if (!selfId) return;
    // Pas de boucle hiérarchique : on remonte la chaîne à partir du responsable choisi.
    const cycle = await client.query(
      `WITH RECURSIVE chain AS (
         SELECT id, manager_id FROM employees WHERE id = $1
         UNION SELECT e.id, e.manager_id FROM employees e JOIN chain c ON e.id = c.manager_id)
       SELECT 1 FROM chain WHERE id = $2`,
      [managerId, selfId],
    );
    if (cycle.rowCount) throw new HttpError(400, 'Cette personne dépend déjà de l’employé : choix impossible.');
  }

  const duplicate = (error: unknown) => {
    const { code } = error as { code?: string };
    if (code === '23505') return new HttpError(409, 'Cette adresse e-mail est déjà utilisée.');
    if (code === '23503') return new HttpError(400, 'Service ou responsable introuvable.');
    return error;
  };

  router.post('/', requireAuth(pool, 'admin_rh'), async (req, res) => {
    const data = schema.parse(req.body);
    checkContract({ type: data.contract, startDate: data.hireDate, endDate: data.contractEnd, trialEnd: data.trialEnd });
    const password = temporaryPassword();
    const hash = await bcrypt.hash(password, 12);
    const id = await transaction(pool, async (client) => {
      await checkManager(client, data.managerId);
      const { rows } = await client.query(
        `INSERT INTO employees (first_name, last_name, email, phone, job_title, department_id, manager_id,
                                role, hire_date, annual_leave_days, is_active, birth_date, address,
                                national_id, social_security, marital_status, children, emergency_name,
                                emergency_phone, salary, contract, password_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)
         RETURNING id`,
        [...values(data), data.contract, hash],
      );
      await client.query(
        'INSERT INTO contracts (employee_id, type, start_date, end_date, trial_end) VALUES ($1, $2, $3, $4, $5)',
        [rows[0].id, data.contract, data.hireDate, data.contractEnd, data.trialEnd],
      );
      await record(client, req.account!.id, 'creation', rows[0].id, { role: data.role });
      return rows[0].id as string;
    }).catch((error) => { throw duplicate(error); });
    // Affiché une seule fois à l'administrateur.
    res.status(201).json({ id, temporaryPassword: password });
  });

  router.put('/:id', requireAuth(pool, 'admin_rh'), async (req, res) => {
    const id = uuid.parse(req.params.id);
    const data = schema.parse(req.body);
    checkOwnRights(req.account!.id, id, data);
    await transaction(pool, async (client) => {
      const before = await snapshot(client, id);
      if (!before) throw new HttpError(404, 'Employé introuvable.');
      await checkManager(client, data.managerId, id);
      // Corriger la date d'embauche déplace aussi le début du premier contrat.
      await client.query(
        `UPDATE contracts c SET start_date = $2 FROM employees e
          WHERE e.id = $1 AND c.employee_id = e.id AND c.start_date = e.hire_date AND e.hire_date <> $2`,
        [id, data.hireDate],
      );
      await client.query(
        `UPDATE employees SET first_name = $1, last_name = $2, email = $3, phone = $4, job_title = $5,
                department_id = $6, manager_id = $7, role = $8, hire_date = $9,
                annual_leave_days = $10, is_active = $11, birth_date = $12, address = $13, national_id = $14,
                social_security = $15, marital_status = $16, children = $17, emergency_name = $18,
                emergency_phone = $19, salary = $20 WHERE id = $21`,
        [...values(data), id],
      );
      await applyRights(client, id, data);
      await recordChanges(client, req.account!.id, id, before);
    }).catch((error) => { throw duplicate(error); });
    res.status(204).end();
  });

  /** Mot de passe provisoire, choisi par l'administrateur ou généré ; la personne devra le remplacer. */
  router.post('/:id/password', requireAuth(pool, 'admin_rh'), async (req, res) => {
    const id = uuid.parse(req.params.id);
    if (id === req.account!.id) throw new HttpError(400, 'Changez votre mot de passe depuis « Mon compte ».');
    const password = z.object({ password: newPassword.optional() }).parse(req.body ?? {}).password ?? temporaryPassword();
    const hash = await bcrypt.hash(password, 12);
    await transaction(pool, async (client) => {
      const { rowCount } = await client.query(
        `UPDATE employees SET password_hash = $2, password_version = password_version + 1,
                must_change_password = true WHERE id = $1`,
        [id, hash],
      );
      if (!rowCount) throw new HttpError(404, 'Employé introuvable.');
      await client.query('DELETE FROM refresh_tokens WHERE employee_id = $1', [id]);
      await record(client, req.account!.id, 'mot_de_passe', id);
    });
    res.json({ temporaryPassword: password });
  });

  return router;
}
