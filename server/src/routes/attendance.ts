import { Router, type Request } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { manages, requireAuth, visible } from '../auth.js';
import { now } from '../clock.js';
import { ATTENDANCE, sendExcel, sheet } from '../excel.js';
import { HttpError } from '../errors.js';
import { loadSettings } from '../payroll/settings.js';
import { isNight, spanOf, withoutBreak } from '../timeclock/compute.js';
import { currentWorkDay, loadTimeclock, recompute, recordAppPunch, shiftFinder } from '../timeclock/service.js';
import { isoDate, month, optionalText, uuid } from '../validation.js';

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
  to_char(a.check_out, 'HH24:MI') AS "checkOut", a.note, a.source,
  a.worked_minutes AS worked, a.late_minutes AS late, a.early_minutes AS early, a.incomplete`;

type Row = { status: string; checkIn: string | null; checkOut: string | null; worked: number | null };
/** Minutes travaillées : calculées par la pointeuse, sinon d'après l'arrivée et le départ saisis, comme pour la paie. */
const workedMinutes = (r: Row, settings: { dailyHours: number; breakMinutes: number }) => r.worked
  ?? (r.checkIn && r.checkOut ? withoutBreak(spanOf(r.checkIn, r.checkOut), settings.dailyHours * 60, settings.breakMinutes) : 0);
const hours = (minutes: number) => Math.round((minutes / 60) * 100) / 100;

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
    const { mode } = await loadTimeclock(pool);
    res.json({
      day, automatic: mode !== 'aucune',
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
    const settings = await loadSettings(pool);
    const people = [...new Map(rows.map((r) => [r.matricule, r])).values()];
    const count = (matricule: string, status: string) => rows.filter((r) => r.matricule === matricule && r.status === status).length;
    const sum = (matricule: string, pick: (r: (typeof rows)[0]) => number) => rows.filter((r) => r.matricule === matricule).reduce((n, r) => n + pick(r), 0);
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
        { title: 'Heures', width: 10, kind: 'number', value: (r) => (r.checkIn && r.checkOut ? hours(workedMinutes(r, settings)) : null) },
        { title: 'Retard (min)', width: 11, kind: 'number', value: (r) => r.late || null },
        { title: 'Départ anticipé (min)', width: 13, kind: 'number', value: (r) => r.early || null },
        { title: 'À vérifier', width: 20, value: (r) => (r.incomplete ? 'Pointage incomplet' : null) },
        { title: 'Note', width: 32, value: (r) => r.note },
      ], rows),
      sheet('Total par personne', [
        ...person,
        ...Object.entries(ATTENDANCE).map(([status, title]) => ({
          title, width: 12, kind: 'number' as const, value: (r: (typeof rows)[0]) => count(r.matricule, status),
        })),
        { title: 'Heures', width: 10, kind: 'number', value: (r) => hours(sum(r.matricule, (x) => workedMinutes(x, settings))) },
        { title: 'Retards (min)', width: 11, kind: 'number', value: (r) => sum(r.matricule, (x) => x.late ?? 0) },
      ], people),
    ]);
  });

  /** Heures, retards et absences du mois, par personne. */
  router.get('/summary', requireAuth(pool, 'admin_rh', 'manager'), async (req, res) => {
    const value = month.parse(req.query.month ?? now().day.slice(0, 7));
    const [{ rows }, settings] = await Promise.all([
      pool.query(
        `SELECT e.id AS "employeeId", e.first_name || ' ' || e.last_name AS employee, l.id IS NOT NULL AS "onLeave", ${COLUMNS}
           FROM employees e JOIN attendance a ON a.employee_id = e.id AND a.day >= $2::date AND a.day < $2::date + interval '1 month'
           LEFT JOIN leave_requests l ON l.employee_id = e.id AND l.status = 'approuve' AND a.day BETWEEN l.start_date AND l.end_date
          WHERE ${visible(req.account!, 1)} ORDER BY e.last_name, e.first_name, e.id`,
        [req.account!.id, `${value}-01`],
      ),
      loadSettings(pool),
    ]);
    res.json([...Map.groupBy(rows, (r) => r.employeeId as string).values()].map((days) => ({
      employeeId: days[0].employeeId, employee: days[0].employee,
      days: days.filter((d) => d.status !== 'absent').length,
      worked: days.reduce((n, d) => n + workedMinutes(d, settings), 0),
      lateDays: days.filter((d) => d.status === 'retard').length,
      late: days.reduce((n, d) => n + (d.late ?? 0), 0),
      early: days.reduce((n, d) => n + (d.early ?? 0), 0),
      // Un congé approuvé prime sur l'absence, comme pour la paie.
      absent: days.filter((d) => d.status === 'absent' && !d.onLeave).length,
      incomplete: days.filter((d) => d.incomplete).length,
    })));
  });

  /** Vérifie que le compte peut saisir pour cette personne. */
  async function managed(req: Request, employeeId: string): Promise<void> {
    const { rows } = await pool.query('SELECT id, manager_id AS "managerId" FROM employees WHERE id = $1', [employeeId]);
    if (!rows[0] || !manages(req.account!, rows[0])) throw new HttpError(404, 'Employé introuvable.');
  }

  router.put('/', requireAuth(pool, 'admin_rh', 'manager'), async (req, res) => {
    const data = entrySchema.parse(req.body);
    if (data.day > now().day) throw new HttpError(400, 'Impossible de saisir une date future.');
    await managed(req, data.employeeId);
    if (data.status !== 'absent' && data.checkIn && data.checkOut && data.checkOut < data.checkIn
      && !isNight((await shiftFinder(pool, [data.employeeId]))(data.employeeId, data.day))) {
      throw new HttpError(409, 'Départ avant l’arrivée : possible seulement avec un horaire de nuit.');
    }
    const absent = data.status === 'absent';
    await pool.query(
      `INSERT INTO attendance (employee_id, day, status, check_in, check_out, note)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (employee_id, day) DO UPDATE
         SET status = excluded.status, check_in = excluded.check_in,
             check_out = excluded.check_out, note = excluded.note, source = 'manuel',
             worked_minutes = NULL, late_minutes = NULL, early_minutes = NULL, incomplete = false`,
      [data.employeeId, data.day, data.status, absent ? null : data.checkIn, absent ? null : data.checkOut, data.note],
    );
    res.status(204).end();
  });

  /** Retire une saisie à la main : la journée redevient celle des pointages. */
  router.delete('/:employeeId/:day', requireAuth(pool, 'admin_rh', 'manager'), async (req, res) => {
    const [id, day] = [uuid.parse(req.params.employeeId), isoDate.parse(req.params.day)];
    await managed(req, id);
    if ((await loadTimeclock(pool)).mode === 'aucune') throw new HttpError(409, 'Le calcul automatique est désactivé.');
    await pool.query("DELETE FROM attendance WHERE employee_id = $1 AND day = $2 AND source = 'manuel'", [id, day]);
    await recompute(pool, { from: day, to: day, ids: [id] });
    res.status(204).end();
  });

  /** Mon mois de présence et ma situation du jour. */
  router.get('/me', requireAuth(pool), async (req, res) => {
    const today = now().day;
    const value = month.parse(req.query.month ?? today.slice(0, 7));
    // De nuit, la journée en cours est encore celle de la veille.
    const { day } = await currentWorkDay(pool, req.account!.id);
    const { appClock } = await loadTimeclock(pool);
    const [days, current] = await Promise.all([
      pool.query(
        `SELECT ${COLUMNS} FROM attendance a WHERE a.employee_id = $1
            AND a.day >= $2::date AND a.day < $2::date + interval '1 month' ORDER BY a.day DESC`,
        [req.account!.id, `${value}-01`],
      ),
      pool.query(`SELECT ${COLUMNS} FROM attendance a WHERE a.employee_id = $1 AND a.day = $2`, [req.account!.id, day]),
    ]);
    res.json({ today: current.rows[0] ?? null, days: days.rows, appClock });
  });

  router.post('/check-in', requireAuth(pool), async (req, res) => {
    const { remote } = z.object({ remote: z.boolean().default(false) }).parse(req.body ?? {});
    const { appClock } = await loadTimeclock(pool);
    if (appClock === 'aucun' || (appClock === 'teletravail' && !remote)) throw new HttpError(403, 'Utilisez la pointeuse : le pointage dans l’application est désactivé.');
    const { day, time: at, late } = await currentWorkDay(pool, req.account!.id);
    // Aucun horaire n'est attendu un jour férié : pas de retard.
    const { rowCount: holiday } = await pool.query('SELECT 1 FROM holidays WHERE day = $1', [day]);
    const status = remote ? 'teletravail' : late && !holiday ? 'retard' : 'present';
    const { rowCount } = await pool.query(
      `INSERT INTO attendance (employee_id, day, status, check_in, source) VALUES ($1, $2, $3, $4, 'application')
       ON CONFLICT DO NOTHING`,
      [req.account!.id, day, status, at],
    );
    if (!rowCount) throw new HttpError(409, 'Votre journée est déjà enregistrée.');
    if (!remote) await recordAppPunch(pool, req.account!.id);
    res.status(201).json({ status, checkIn: at });
  });

  router.post('/check-out', requireAuth(pool), async (req, res) => {
    const { appClock } = await loadTimeclock(pool);
    const { day, time: at } = await currentWorkDay(pool, req.account!.id);
    const { rows } = await pool.query<{ status: string }>(
      `UPDATE attendance SET check_out = $3
        WHERE employee_id = $1 AND day = $2 AND check_in IS NOT NULL AND check_out IS NULL AND ($4 = 'tous' OR status = 'teletravail')
        RETURNING status`,
      [req.account!.id, day, at, appClock],
    );
    if (!rows[0]) throw new HttpError(409, 'Aucune arrivée en cours à clôturer.');
    if (rows[0].status !== 'teletravail') await recordAppPunch(pool, req.account!.id);
    res.json({ checkOut: at });
  });

  return router;
}
