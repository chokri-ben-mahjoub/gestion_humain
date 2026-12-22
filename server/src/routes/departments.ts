import { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { requireAuth } from '../auth.js';
import { HttpError } from '../errors.js';
import { uuid } from '../validation.js';

const schema = z.object({ name: z.string().trim().min(2, 'Nom de service trop court.').max(60) });

export function departmentsRouter(pool: pg.Pool): Router {
  const router = Router();

  router.get('/', requireAuth(pool), async (_req, res) => {
    const { rows } = await pool.query(
      `SELECT d.id, d.name, count(e.id)::int AS headcount
         FROM departments d LEFT JOIN employees e ON e.department_id = d.id AND e.is_active
        GROUP BY d.id ORDER BY d.name`,
    );
    res.json(rows);
  });

  router.post('/', requireAuth(pool, 'admin_rh'), async (req, res) => {
    const { name } = schema.parse(req.body);
    const { rows } = await pool.query(
      'INSERT INTO departments (name) VALUES ($1) ON CONFLICT DO NOTHING RETURNING id, name', [name],
    );
    if (!rows[0]) throw new HttpError(409, 'Ce service existe déjà.');
    res.status(201).json(rows[0]);
  });

  router.delete('/:id', requireAuth(pool, 'admin_rh'), async (req, res) => {
    await pool.query('DELETE FROM departments WHERE id = $1', [uuid.parse(req.params.id)]);
    res.status(204).end();
  });

  return router;
}
