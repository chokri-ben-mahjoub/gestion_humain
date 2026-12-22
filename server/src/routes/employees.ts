import { randomInt } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { requireAuth, visible } from '../auth.js';
import { HttpError } from '../errors.js';
import { transaction } from '../db/pool.js';
import { email, isoDate, optionalId, optionalText, personName, uuid } from '../validation.js';

const schema = z.object({
  firstName: personName,
  lastName: personName,
  email,
  phone: optionalText,
  jobTitle: z.string().trim().min(2, 'Poste requis.').max(80),
  departmentId: optionalId,
  managerId: optionalId,
  role: z.enum(['admin_rh', 'manager', 'employe'], 'Rôle invalide.'),
  contract: z.enum(['cdi', 'cdd', 'stage', 'freelance'], 'Contrat invalide.'),
  hireDate: isoDate,
  annualLeaveDays: z.coerce.number().int().min(0).max(60, 'Solde annuel : 60 jours au maximum.'),
  isActive: z.boolean().default(true),
});

const FIELDS = `e.id, e.matricule, e.first_name AS "firstName", e.last_name AS "lastName", e.email, e.phone,
  e.job_title AS "jobTitle", e.department_id AS "departmentId", d.name AS department,
  e.manager_id AS "managerId", m.first_name || ' ' || m.last_name AS manager,
  e.role, e.contract, e.hire_date AS "hireDate", e.annual_leave_days AS "annualLeaveDays", e.is_active AS "isActive"`;
const FROM = `FROM employees e
  LEFT JOIN departments d ON d.id = e.department_id
  LEFT JOIN employees m ON m.id = e.manager_id`;

/** Mot de passe provisoire sans caractères ambigus. */
function temporaryPassword(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({ length: 12 }, () => alphabet[randomInt(alphabet.length)]).join('');
}

export function employeesRouter(pool: pg.Pool): Router {
  const router = Router();

  router.get('/', requireAuth(pool, 'admin_rh', 'manager'), async (req, res) => {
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
    res.json(rows);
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
    res.json(rows[0]);
  });

  const values = (d: z.infer<typeof schema>) => [
    d.firstName, d.lastName, d.email.toLowerCase(), d.phone, d.jobTitle, d.departmentId, d.managerId,
    d.role, d.contract, d.hireDate, d.annualLeaveDays, d.isActive,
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
    const password = temporaryPassword();
    const hash = await bcrypt.hash(password, 12);
    const id = await transaction(pool, async (client) => {
      await checkManager(client, data.managerId);
      const { rows } = await client.query(
        `INSERT INTO employees (first_name, last_name, email, phone, job_title, department_id, manager_id,
                                role, contract, hire_date, annual_leave_days, is_active, password_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
        [...values(data), hash],
      );
      return rows[0].id as string;
    }).catch((error) => { throw duplicate(error); });
    // Affiché une seule fois à l'administrateur.
    res.status(201).json({ id, temporaryPassword: password });
  });

  router.put('/:id', requireAuth(pool, 'admin_rh'), async (req, res) => {
    const id = uuid.parse(req.params.id);
    const data = schema.parse(req.body);
    if (id === req.account!.id && (data.role !== 'admin_rh' || !data.isActive)) {
      throw new HttpError(400, 'Vous ne pouvez pas retirer vos propres droits ni désactiver votre compte.');
    }
    await transaction(pool, async (client) => {
      await checkManager(client, data.managerId, id);
      const { rowCount } = await client.query(
        `UPDATE employees SET first_name = $1, last_name = $2, email = $3, phone = $4, job_title = $5,
                department_id = $6, manager_id = $7, role = $8, contract = $9, hire_date = $10,
                annual_leave_days = $11, is_active = $12 WHERE id = $13`,
        [...values(data), id],
      );
      if (!rowCount) throw new HttpError(404, 'Employé introuvable.');
      if (!data.isActive) await client.query('DELETE FROM refresh_tokens WHERE employee_id = $1', [id]);
      // Qui devient simple employé n'est plus responsable de personne.
      if (data.role === 'employe') await client.query('UPDATE employees SET manager_id = NULL WHERE manager_id = $1', [id]);
    }).catch((error) => { throw duplicate(error); });
    res.status(204).end();
  });

  router.post('/:id/password', requireAuth(pool, 'admin_rh'), async (req, res) => {
    const id = uuid.parse(req.params.id);
    if (id === req.account!.id) throw new HttpError(400, 'Changez votre mot de passe depuis « Mon compte ».');
    const password = temporaryPassword();
    const { rowCount } = await pool.query(
      `UPDATE employees SET password_hash = $2, password_version = password_version + 1,
              must_change_password = true WHERE id = $1`,
      [id, await bcrypt.hash(password, 12)],
    );
    if (!rowCount) throw new HttpError(404, 'Employé introuvable.');
    await pool.query('DELETE FROM refresh_tokens WHERE employee_id = $1', [id]);
    res.json({ temporaryPassword: password });
  });

  return router;
}
