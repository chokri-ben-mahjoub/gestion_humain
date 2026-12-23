import { Router } from 'express';
import type pg from 'pg';
import { requireAuth, visible, type Page } from '../auth.js';
import { now } from '../clock.js';
import { deadlines } from './contracts.js';

export function dashboardRouter(pool: pg.Pool): Router {
  const router = Router();

  router.get('/', requireAuth(pool, 'admin_rh', 'manager'), async (req, res) => {
    const account = req.account!;
    const today = now().day;
    const scope = visible(account, 1);
    // $2 : aujourd'hui.
    const employed = 'e.is_active AND (e.departure_date IS NULL OR e.departure_date >= $2::date)';
    const [figures, departments, trend, pending, away, due] = await Promise.all([
      pool.query(
        `SELECT count(*)::int AS headcount,
                count(*) FILTER (WHERE a.status IN ('present', 'retard', 'teletravail'))::int AS present,
                count(*) FILTER (WHERE a.status = 'retard')::int AS late,
                count(*) FILTER (WHERE a.status = 'absent' AND l.id IS NULL)::int AS absent,
                count(*) FILTER (WHERE l.id IS NOT NULL)::int AS "onLeave"
           FROM employees e
           LEFT JOIN attendance a ON a.employee_id = e.id AND a.day = $2
           LEFT JOIN leave_requests l ON l.employee_id = e.id AND l.status = 'approuve'
                AND $2::date BETWEEN l.start_date AND l.end_date
          WHERE ${scope} AND ${employed}`,
        [account.id, today],
      ),
      pool.query(
        `SELECT coalesce(d.name, 'Sans service') AS name, count(*)::int AS count
           FROM employees e LEFT JOIN departments d ON d.id = e.department_id
          WHERE ${scope} AND ${employed} GROUP BY 1 ORDER BY 2 DESC, 1`,
        [account.id, today],
      ),
      // Les dix derniers jours ouvrés, hors jours fériés.
      pool.query(
        `WITH days AS (
           SELECT d::date AS day FROM generate_series($2::date - 30, $2::date, interval '1 day') d
            WHERE extract(isodow FROM d) < 6 AND NOT EXISTS (SELECT 1 FROM holidays h WHERE h.day = d::date)
            ORDER BY 1 DESC LIMIT 10)
         SELECT days.day,
                count(a.employee_id) FILTER (WHERE a.status <> 'absent')::int AS present,
                count(a.employee_id) FILTER (WHERE a.status = 'absent')::int AS absent
           FROM days
           LEFT JOIN (attendance a JOIN employees e ON e.id = a.employee_id AND ${scope}) ON a.day = days.day
          GROUP BY days.day ORDER BY days.day`,
        [account.id, today],
      ),
      pool.query(
        `SELECT count(*)::int AS count FROM leave_requests l JOIN employees e ON e.id = l.employee_id
          WHERE ${scope} AND l.status = 'en_attente'
            AND (l.employee_id <> $1 OR $2::boolean)`,
        [account.id, account.role === 'admin_rh' && !account.managerId],
      ),
      pool.query(
        `SELECT e.id AS "employeeId", e.first_name || ' ' || e.last_name AS employee, l.type, l.start_date AS "startDate",
                l.end_date AS "endDate"
           FROM leave_requests l JOIN employees e ON e.id = l.employee_id
          WHERE ${scope} AND l.status = 'approuve' AND l.end_date >= $2 AND l.start_date <= $2::date + 14
          ORDER BY l.start_date LIMIT 8`,
        [account.id, today],
      ),
      deadlines(pool, account, today),
    ]);
    // Rien de ce qui vient d'une page fermée au rôle.
    const open = (name: Page) => !account.closedPages.includes(name);
    res.json({
      today,
      ...figures.rows[0],
      ...(!open('presences') && { present: 0, late: 0, absent: 0, onLeave: 0 }),
      pendingLeaves: open('conges') ? pending.rows[0].count : 0,
      departments: departments.rows,
      trend: open('presences') ? trend.rows : [],
      upcoming: open('conges') || open('planning') ? away.rows : [],
      deadlines: due,
    });
  });

  return router;
}
