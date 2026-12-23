import { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { PAGES, requireAuth, type Role } from '../auth.js';
import { transaction } from '../db/pool.js';
import { HttpError } from '../errors.js';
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

/** Comptes et accès par rôle, réservés aux RH. Le mot de passe passe par /api/employees/:id/password. */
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
      await client.query('DELETE FROM closed_pages');
      for (const name of ['manager', 'employe'] as const) {
        await client.query(
          'INSERT INTO closed_pages (role, page) SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING', [name, data[name]],
        );
      }
    });
    res.status(204).end();
  });

  router.put('/:id', admin, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const data = userSchema.parse(req.body);
    checkOwnRights(req.account!.id, id, data);
    await transaction(pool, async (client) => {
      const { rowCount } = await client.query(
        'UPDATE employees SET first_name = $2, last_name = $3, email = $4, role = $5, is_active = $6 WHERE id = $1',
        [id, data.firstName, data.lastName, data.email.toLowerCase(), data.role, data.isActive],
      );
      if (!rowCount) throw new HttpError(404, 'Utilisateur introuvable.');
      await applyRights(client, id, data);
    }).catch((error) => {
      if (error?.code === '23505') throw new HttpError(409, 'Cette adresse e-mail est déjà utilisée.');
      throw error;
    });
    res.status(204).end();
  });

  return router;
}
