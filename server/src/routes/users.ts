import bcrypt from 'bcryptjs';
import { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { PAGES, requireAuth, type Role } from '../auth.js';
import { config } from '../config.js';
import { addDemo } from '../db/demo.js';
import { transaction } from '../db/pool.js';
import { HttpError } from '../errors.js';
import { record, recordChanges, snapshot } from '../history.js';
import { limit } from '../rateLimit.js';
import { email, personName, uuid } from '../validation.js';

export const role = z.enum(['admin_rh', 'manager', 'employe'], 'Rôle invalide.');

const userSchema = z.object({ firstName: personName, lastName: personName, email, role, isActive: z.boolean() });
const accessSchema = z.object({
  manager: z.array(z.enum(PAGES.manager, 'Page invalide.')),
  employe: z.array(z.enum(PAGES.employe, 'Page invalide.')),
});

/** Un administrateur ne peut pas se couper lui-même l'accès. */
export function checkOwnRights(selfId: string, id: string, next: { role: Role; isActive: boolean }): void {
  if (id === selfId && (next.role !== 'admin_rh' || !next.isActive)) {
    throw new HttpError(400, 'Vous ne pouvez pas retirer vos propres droits ni désactiver votre compte.');
  }
}

/** Conséquences d'un changement de rôle ou d'état du compte. */
export async function applyRights(client: pg.PoolClient, id: string, next: { role: Role; isActive: boolean }): Promise<void> {
  if (!next.isActive) await client.query('DELETE FROM refresh_tokens WHERE employee_id = $1', [id]);
  // Qui devient simple employé n'est plus responsable de personne.
  if (next.role === 'employe') await client.query('UPDATE employees SET manager_id = NULL WHERE manager_id = $1', [id]);
}

/** Données effacées par la réinitialisation. Les réglages (paie, pointeuse, horaires, jours fériés, accès) restent. */
const RESET_TABLES = [
  'leave_requests', 'attendance', 'documents', 'payroll_items', 'payslips', 'contracts', 'loan_repayments', 'loans',
  'admin_requests', 'notifications', 'expenses', 'objectives', 'reviews', 'settlements', 'shift_assignments',
  'punches', 'clock_users', 'action_log',
];

const demoSchema = z.object({ password: z.string().min(1, 'Mot de passe requis.').max(200) });

const resetSchema = z.object({
  password: z.string().min(1, 'Mot de passe requis.').max(200),
  confirmation: z.literal('VIDER', 'Tapez VIDER pour confirmer.'),
});

/** Comptes, accès par rôle et historique, réservés aux RH. Le mot de passe passe par /api/employees/:id/password. */
export function usersRouter(pool: pg.Pool): Router {
  const router = Router();
  const admin = requireAuth(pool, 'admin_rh');

  router.get('/', admin, async (_req, res) => {
    const { rows } = await pool.query(
      `SELECT e.id, e.matricule, e.first_name AS "firstName", e.last_name AS "lastName", e.email, e.role,
              e.is_active AS "isActive", e.must_change_password AS "mustChangePassword",
              (SELECT count(*)::int FROM employees r WHERE r.manager_id = e.id) AS reports
         FROM employees e ORDER BY e.last_name, e.first_name`,
    );
    res.json(rows);
  });

  /** Pages fermées à chaque rôle. */
  router.get('/access', admin, async (_req, res) => {
    const { rows } = await pool.query<{ role: 'manager' | 'employe'; page: string }>('SELECT role, page FROM closed_pages');
    const closed = (name: string) => rows.filter((r) => r.role === name).map((r) => r.page);
    res.json({ manager: closed('manager'), employe: closed('employe') });
  });

  router.put('/access', admin, async (req, res) => {
    const data = accessSchema.parse(req.body);
    await transaction(pool, async (client) => {
      // Deux enregistrements simultanés se suivent : l'historique compare toujours au dernier état.
      await client.query('LOCK TABLE closed_pages IN SHARE ROW EXCLUSIVE MODE');
      const { rows } = await client.query<{ role: string; page: string }>('DELETE FROM closed_pages RETURNING role, page');
      const before = new Set(rows.map((r) => `${r.role}:${r.page}`));
      const after = new Set((['manager', 'employe'] as const).flatMap((name) => data[name].map((p) => `${name}:${p}`)));
      const closed = [...after].filter((x) => !before.has(x));
      const opened = [...before].filter((x) => !after.has(x));
      if (closed.length || opened.length) await record(client, req.account!.id, 'acces', null, { opened, closed });
      for (const name of ['manager', 'employe'] as const) {
        await client.query(
          'INSERT INTO closed_pages (role, page) SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING', [name, data[name]],
        );
      }
    });
    res.status(204).end();
  });

  /** Cinquante actions, de la plus récente à la plus ancienne ; `before` donne la suite. */
  router.get('/history', admin, async (req, res) => {
    const query = z.object({
      action: z.enum(['creation', 'modification', 'mot_de_passe', 'acces', '']).default(''),
      before: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    }).parse(req.query);
    const { rows } = await pool.query(
      `SELECT h.id::float8 AS id, h.action, h.data, h.actor_id AS "actorId", h.target_id AS "targetId",
              a.first_name || ' ' || a.last_name AS actor, p.first_name || ' ' || p.last_name AS target,
              to_char(h.created_at AT TIME ZONE $1, 'YYYY-MM-DD') AS day, to_char(h.created_at AT TIME ZONE $1, 'HH24:MI') AS time
         FROM action_log h
         LEFT JOIN employees a ON a.id = h.actor_id
         LEFT JOIN employees p ON p.id = h.target_id
        WHERE ($2 = '' OR h.action = $2) AND ($3::bigint IS NULL OR h.id < $3)
        ORDER BY h.id DESC LIMIT 51`,
      [config.timeZone, query.action, query.before ?? null],
    );
    res.json({ items: rows.slice(0, 50), more: rows.length > 50 });
  });

  /** Efface toutes les données ; seul le compte de l'administrateur qui le demande est gardé. */
  const limiter = () => limit(10, 'Trop de tentatives. Réessayez dans quelques minutes.');
  /** Renvoie l'empreinte du mot de passe de l'administrateur après l'avoir vérifié. */
  const checkPassword = async (id: string, password: string): Promise<string> => {
    const { rows } = await pool.query<{ password_hash: string }>('SELECT password_hash FROM employees WHERE id = $1', [id]);
    if (!(await bcrypt.compare(password, rows[0]!.password_hash))) {
      throw new HttpError(400, 'Le mot de passe actuel est incorrect.');
    }
    return rows[0]!.password_hash;
  };

  router.post('/reset', admin, ...limiter(), async (req, res) => {
    const data = resetSchema.parse(req.body);
    const id = req.account!.id;
    await checkPassword(id, data.password);
    await transaction(pool, async (client) => {
      await client.query(`TRUNCATE ${RESET_TABLES.join(', ')} RESTART IDENTITY`);
      await client.query('UPDATE employees SET manager_id = NULL, department_id = NULL WHERE id = $1', [id]);
      await client.query('DELETE FROM employees WHERE id <> $1', [id]);
      await client.query('DELETE FROM departments');
    });
    res.status(204).end();
  });

  /** Ajoute des personnes fictives, avec le mot de passe de l'administrateur ; seulement sur une base vidée. */
  router.post('/demo', admin, ...limiter(), async (req, res) => {
    const data = demoSchema.parse(req.body);
    const id = req.account!.id;
    const hash = await checkPassword(id, data.password);
    const people = await transaction(pool, async (client) => {
      await client.query('LOCK TABLE employees IN SHARE ROW EXCLUSIVE MODE');
      if ((await client.query('SELECT 1 FROM employees WHERE id <> $1 LIMIT 1', [id])).rowCount) {
        throw new HttpError(409, 'Videz d’abord les données : la démonstration s’ajoute à une base vide.');
      }
      return addDemo(client, id, hash);
    });
    res.status(201).json({ people });
  });

  router.put('/:id', admin, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const data = userSchema.parse(req.body);
    checkOwnRights(req.account!.id, id, data);
    await transaction(pool, async (client) => {
      const before = await snapshot(client, id);
      if (!before) throw new HttpError(404, 'Utilisateur introuvable.');
      await client.query(
        'UPDATE employees SET first_name = $2, last_name = $3, email = $4, role = $5, is_active = $6 WHERE id = $1',
        [id, data.firstName, data.lastName, data.email.toLowerCase(), data.role, data.isActive],
      );
      await applyRights(client, id, data);
      await recordChanges(client, req.account!.id, id, before);
    }).catch((error) => {
      if (error?.code === '23505') throw new HttpError(409, 'Cette adresse e-mail est déjà utilisée.');
      throw error;
    });
    res.status(204).end();
  });

  return router;
}
