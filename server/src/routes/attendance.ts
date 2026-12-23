import { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { manages, requireAuth, visible } from '../auth.js';
import { now } from '../clock.js';
import { ATTENDANCE, sendExcel, sheet } from '../excel.js';
import { HttpError } from '../errors.js';
import { isoDate, month, optionalText, uuid } from '../validation.js';

/** À partir de cette heure, un pointage d'arrivée compte comme un retard. */
export const LATE_AFTER = '09:15';

const time = z.union([z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Heure invalide.'), z.literal('')])
  .nullish().transform((v) => v || null);
const entrySchema = z.object({
  employeeId: uuid,
  day: isoDate,
  status: z.enum(['present', 'retard', 'teletravail', 'absent'], 'Statut invalide.'),
  checkIn: time,
  checkOut: time,
  note: optionalText,
});

const COLUMNS = `a.day, a.status, to_char(a.check_in, 'HH24:MI') AS "checkIn",
  to_char(a.check_out, 'HH24:MI') AS "checkOut", a.note`;

export function attendanceRouter(pool: pg.Pool): Router {
  const router = Router();

  /** Feuille d'une journée : chaque personne visible, avec sa saisie et son congé éventuel. */
  router.get('/day', requireAuth(pool, 'admin_rh', 'manager'), async (req, res) => {
    const day = isoDate.parse(req.query.day ?? now().day);
    const holiday = await pool.query('SELECT name FROM holidays WHERE day = $1', [day]);
    const { rows } = await pool.query(
      `SELECT e.id AS "employeeId", e.first_name || ' ' || e.last_name AS employee, e.job_title AS "jobTitle",
              e.manager_id AS "managerId", ${COLUMNS}, l.type AS leave
         FROM employees e
         LEFT JOIN attendance a ON a.employee_id = e.id AND a.day = $2
         LEFT JOIN leave_requests l ON l.employee_id = e.id AND l.status = 'approuve'
              AND $2::date BETWEEN l.start_date AND l.end_date
        WHERE ${visible(req.account!, 1)} AND e.is_active AND e.hire_date <= $2
          AND (e.departure_date IS NULL OR e.departure_date >= $2)
        ORDER BY e.last_name, e.first_name`,
      [req.account!.id, day],
    );
    res.json({
      day,
      holiday: holiday.rows[0]?.name ?? null,
      people: rows.map(({ managerId, ...row }) => ({
        ...row, day, canEdit: manages(req.account!, { id: row.employeeId, managerId }),
      })),
    });
  });

  /** Saisies du mois et leur total par personne. */
  router.get('/export', requireAuth(pool, 'admin_rh', 'manager'), async (req, res) => {
    const value = month.parse(req.query.month);
    const { rows } = await pool.query(
      `SELECT e.matricule, e.first_name || ' ' || e.last_name AS employee, d.name AS department, ${COLUMNS}
         FROM attendance a JOIN employees e ON e.id = a.employee_id
         LEFT JOIN departments d ON d.id = e.department_id
        WHERE ${visible(req.account!, 1)} AND a.day >= $2::date AND a.day < $2::date + interval '1 month'
        ORDER BY e.last_name, e.first_name, e.id, a.day`,
      [req.account!.id, `${value}-01`],
    );
    const people = [...new Map(rows.map((r) => [r.matricule, r])).values()];
    const count = (matricule: string, status: string) => rows.filter((r) => r.matricule === matricule && r.status === status).length;
    const person = [
      { title: 'Matricule', width: 12, value: (r: (typeof rows)[0]) => r.matricule },
      { title: 'Employé', width: 26, value: (r: (typeof rows)[0]) => r.employee },
      { title: 'Service', width: 18, value: (r: (typeof rows)[0]) => r.department },
    ];
    await sendExcel(res, `presences-${value}.xlsx`, [
      sheet('Présences', [
        ...person,
        { title: 'Jour', width: 13, kind: 'date', value: (r) => r.day },
        { title: 'Statut', width: 13, value: (r) => ATTENDANCE[r.status] },
        { title: 'Arrivée', width: 10, value: (r) => r.checkIn },
        { title: 'Départ', width: 10, value: (r) => r.checkOut },
        { title: 'Note', width: 32, value: (r) => r.note },
      ], rows),
      sheet('Total par personne', [
        ...person,
        ...Object.entries(ATTENDANCE).map(([status, title]) => ({
          title, width: 12, kind: 'number' as const, value: (r: (typeof rows)[0]) => count(r.matricule, status),
        })),
      ], people),
    ]);
  });

  router.put('/', requireAuth(pool, 'admin_rh', 'manager'), async (req, res) => {
    const data = entrySchema.parse(req.body);
    if (data.day > now().day) throw new HttpError(400, 'Impossible de saisir une date future.');
    const { rows } = await pool.query(
      'SELECT id, manager_id AS "managerId" FROM employees WHERE id = $1', [data.employeeId],
    );
    if (!rows[0] || !manages(req.account!, rows[0])) throw new HttpError(404, 'Employé introuvable.');
    const absent = data.status === 'absent';
    await pool.query(
      `INSERT INTO attendance (employee_id, day, status, check_in, check_out, note)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (employee_id, day) DO UPDATE
         SET status = excluded.status, check_in = excluded.check_in,
             check_out = excluded.check_out, note = excluded.note`,
      [data.employeeId, data.day, data.status, absent ? null : data.checkIn, absent ? null : data.checkOut, data.note],
    );
    res.status(204).end();
  });

  /** Mon mois de présence et ma situation du jour. */
  router.get('/me', requireAuth(pool), async (req, res) => {
    const today = now().day;
    const value = month.parse(req.query.month ?? today.slice(0, 7));
    const [days, current] = await Promise.all([
      pool.query(
        `SELECT ${COLUMNS} FROM attendance a WHERE a.employee_id = $1
            AND a.day >= $2::date AND a.day < $2::date + interval '1 month' ORDER BY a.day DESC`,
        [req.account!.id, `${value}-01`],
      ),
      pool.query(`SELECT ${COLUMNS} FROM attendance a WHERE a.employee_id = $1 AND a.day = $2`, [req.account!.id, today]),
    ]);
    res.json({ today: current.rows[0] ?? null, days: days.rows });
  });

  router.post('/check-in', requireAuth(pool), async (req, res) => {
    const { remote } = z.object({ remote: z.boolean().default(false) }).parse(req.body ?? {});
    const { day, time: at } = now();
    // Aucun horaire n'est attendu un jour férié : pas de retard.
    const { rowCount: holiday } = await pool.query('SELECT 1 FROM holidays WHERE day = $1', [day]);
    const status = remote ? 'teletravail' : at > LATE_AFTER && !holiday ? 'retard' : 'present';
    const { rowCount } = await pool.query(
      `INSERT INTO attendance (employee_id, day, status, check_in) VALUES ($1, $2, $3, $4)
       ON CONFLICT DO NOTHING`,
      [req.account!.id, day, status, at],
    );
    if (!rowCount) throw new HttpError(409, 'Votre journée est déjà enregistrée.');
    res.status(201).json({ status, checkIn: at });
  });

  router.post('/check-out', requireAuth(pool), async (req, res) => {
    const { day, time: at } = now();
    const { rowCount } = await pool.query(
      `UPDATE attendance SET check_out = $3
        WHERE employee_id = $1 AND day = $2 AND check_in IS NOT NULL AND check_out IS NULL`,
      [req.account!.id, day, at],
    );
    if (!rowCount) throw new HttpError(409, 'Aucune arrivée en cours à clôturer.');
    res.json({ checkOut: at });
  });

  return router;
}
