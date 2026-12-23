import type pg from 'pg';
import { z } from 'zod';
import { now } from '../clock.js';
import { transaction } from '../db/pool.js';
import { HttpError } from '../errors.js';
import { isoDate } from '../validation.js';
import { addDays, bounds, clock, computeDay, cut, dayStart, isNight, weekday, type DayResult, type Shift } from './compute.js';

type Db = pg.Pool | pg.PoolClient;

export const settingsSchema = z.object({
  /** Sans pointeuse, fichiers seulement, ou appareils connectés (les fichiers restent possibles). */
  mode: z.enum(['aucune', 'fichier', 'appareils'], 'Mode invalide.'),
  /** Aucune journée n'est calculée avant cette date. */
  since: isoDate,
  markAbsent: z.boolean(),
  pairing: z.enum(['premier_dernier', 'paires'], 'Méthode de calcul invalide.'),
  duplicateMinutes: z.coerce.number('Valeur invalide.').int('Valeur invalide.').min(0, 'Valeur invalide.').max(60, 'Valeur invalide.'),
  countEarly: z.boolean(),
  /** Qui peut pointer depuis l'application. */
  appClock: z.enum(['tous', 'teletravail', 'aucun'], 'Valeur invalide.'),
});
export type TimeclockSettings = z.infer<typeof settingsSchema>;

export async function loadTimeclock(db: Db): Promise<TimeclockSettings> {
  const { rows } = await db.query<{ data: TimeclockSettings }>('SELECT data FROM timeclock_settings');
  const defaults: TimeclockSettings = {
    mode: 'aucune', since: `${now().day.slice(0, 7)}-01`, markAbsent: true, pairing: 'premier_dernier',
    duplicateMinutes: 3, countEarly: false, appClock: 'tous',
  };
  return { ...defaults, ...rows[0]?.data };
}

export async function loadShifts(db: Db): Promise<Shift[]> {
  const { rows } = await db.query<Shift>(
    `SELECT id, name, to_char(start_time, 'HH24:MI') AS start, to_char(end_time, 'HH24:MI') AS "end",
            break_minutes AS "breakMinutes", late_minutes AS "lateMinutes", days, is_default AS "isDefault"
       FROM shifts ORDER BY is_default DESC, name`,
  );
  return rows;
}

/** Donne l'horaire d'une personne un jour donné. */
export async function shiftFinder(db: Db, ids: string[]): Promise<(employeeId: string, day: string) => Shift> {
  const shifts = new Map((await loadShifts(db)).map((s) => [s.id, s]));
  const fallback = [...shifts.values()].find((s) => s.isDefault)!;
  const { rows } = await db.query<{ employeeId: string; startDate: string; shiftId: string }>(
    `SELECT employee_id AS "employeeId", start_date AS "startDate", shift_id AS "shiftId"
       FROM shift_assignments WHERE employee_id = ANY($1) ORDER BY start_date DESC`,
    [ids],
  );
  const byPerson = Map.groupBy(rows, (r) => r.employeeId);
  return (id, day) => shifts.get(byPerson.get(id)?.find((a) => a.startDate <= day)?.shiftId ?? '') ?? fallback;
}

/** Journée de travail en cours : pour une équipe de nuit, celle de la veille jusqu'à la fin du service. */
export async function currentWorkDay(db: Db, employeeId: string): Promise<{ day: string; time: string; shift: Shift; late: boolean }> {
  const { day: today, time } = now();
  const shiftOn = await shiftFinder(db, [employeeId]);
  const yesterday = addDays(today, -1);
  const before = shiftOn(employeeId, yesterday);
  const instant = dayStart(today) + clock(time);
  const day = isNight(before) && instant < cut(before, yesterday, shiftOn(employeeId, today)) ? yesterday : today;
  const shift = shiftOn(employeeId, day);
  return { day, time, shift, late: shift.days.includes(weekday(day)) && instant > bounds(shift, day).start + shift.lateMinutes };
}

/** Numéro tel que l'appareil l'envoie, sans les zéros ajoutés devant par certains fichiers. */
export const normalizePin = (pin: string) => pin.trim().replace(/^0+(?=\d+$)/, '').slice(0, 40);

export interface Punch { pin: string; at: string }
/** Date et heure réelles : « 2026-02-31 » est refusé. */
export const punchTime = z.string().regex(/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?$/, 'Date de pointage invalide.')
  .transform((v) => (v.length === 16 ? `${v}:00` : v).replace(' ', 'T'))
  .refine((v) => {
    const date = new Date(`${v}Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(v);
  }, 'Date de pointage invalide.');

/** Enregistre des pointages puis recalcule les journées touchées. Un pointage déjà connu est ignoré. */
export async function ingest(
  pool: pg.Pool, punches: Punch[], source: 'pointeuse' | 'fichier', deviceId: string | null = null,
): Promise<{ received: number; added: number; rejected: number; unknown: number }> {
  // Une horloge déréglée ne doit pas créer de journées à venir.
  const limit = `${addDays(now().day, 1)}T23:59:59`;
  const valid = punches.map((p) => ({ pin: normalizePin(p.pin), at: p.at }))
    .filter((p) => p.pin && p.at >= '2000-01-01' && p.at <= limit && punchTime.safeParse(p.at).success);
  const days: string[] = [];
  let added = 0;
  let unknown = 0;
  for (let i = 0; i < valid.length; i += 5000) {
    const part = valid.slice(i, i + 5000);
    const { rows } = await pool.query<{ known: boolean; day: string }>(
      `INSERT INTO punches (pin, at, employee_id, device_id, source)
       SELECT u.pin, u.at, (SELECT e.id FROM employees e WHERE e.clock_id = u.pin OR upper(e.matricule) = upper(u.pin)
                             ORDER BY e.clock_id IS NOT DISTINCT FROM u.pin DESC LIMIT 1), $3, $4
         FROM unnest($1::text[], $2::timestamp[]) AS u(pin, at)
       ON CONFLICT DO NOTHING RETURNING employee_id IS NOT NULL AS known, at::date AS day`,
      [part.map((p) => p.pin), part.map((p) => p.at), deviceId, source],
    );
    added += rows.length;
    unknown += rows.filter((r) => !r.known).length;
    days.push(...new Set(rows.map((r) => r.day)));
  }
  if (deviceId && valid.length) {
    const last = valid.reduce((max, p) => (p.at > max ? p.at : max), '');
    await pool.query('UPDATE clock_devices SET last_punch_at = greatest(last_punch_at, $2::timestamp) WHERE id = $1', [deviceId, last]);
  }
  if (days.length) {
    days.sort();
    // La veille aussi : fin de nuit. Et la semaine écoulée : absences des jours sans aucun pointage reçu depuis.
    const from = [addDays(days[0]!, -1), addDays(now().day, -7)].sort()[0]!;
    await recompute(pool, { from, to: now().day });
  }
  return { received: punches.length, added, rejected: punches.length - valid.length, unknown };
}

export async function saveUsers(db: Db, users: { pin: string; name: string }[]): Promise<void> {
  const byPin = new Map(users.map((u) => [normalizePin(u.pin), u.name.trim().slice(0, 80)]));
  byPin.delete('');
  if (!byPin.size) return;
  await db.query(
    `INSERT INTO clock_users (pin, name) SELECT * FROM unnest($1::text[], $2::text[])
     ON CONFLICT (pin) DO UPDATE SET name = excluded.name WHERE excluded.name <> ''`,
    [[...byPin.keys()], [...byPin.values()]],
  );
}

/**
 * Recalcule les présences d'après les pointages. Une saisie à la main et un télétravail ne sont jamais remplacés.
 * Sans `ids` : les personnes qui utilisent la pointeuse.
 */
export async function recompute(pool: pg.Pool, range: { from: string; to: string; ids?: string[] }): Promise<void> {
  await transaction(pool, async (client) => {
    // Un calcul à la fois : deux envois simultanés écriraient les mêmes journées.
    await client.query('SELECT pg_advisory_xact_lock(728102)');
    const settings = await loadTimeclock(client);
    if (settings.mode === 'aucune') return;
    const { day: today, time } = now();
    const from = range.from > settings.since ? range.from : settings.since;
    const to = range.to < today ? range.to : today;
    if (from > to) return;
    const instantNow = dayStart(today) + clock(time);

    const { rows: people } = await client.query<{ id: string; hireDate: string; departureDate: string | null; isActive: boolean; hasClockId: boolean; tracked: boolean }>(
      `SELECT * FROM (
         SELECT e.id, e.hire_date AS "hireDate", e.departure_date AS "departureDate", e.is_active AS "isActive",
                e.clock_id IS NOT NULL AS "hasClockId",
                e.clock_id IS NOT NULL OR EXISTS (SELECT 1 FROM punches p WHERE p.employee_id = e.id AND p.source <> 'application'
                   AND p.at >= $1::date AND p.at < $2::date + 2) AS tracked
           FROM employees e WHERE $3::uuid[] IS NULL OR e.id = ANY($3)) x
        WHERE tracked OR $3::uuid[] IS NOT NULL`,
      [from, to, range.ids ?? null],
    );
    const ids = people.map((p) => p.id);
    if (!ids.length) return;
    const shiftOn = await shiftFinder(client, ids);
    const { rows: holidays } = await client.query<{ day: string }>('SELECT day FROM holidays WHERE day BETWEEN $1 AND $2', [from, to]);
    const off = new Set(holidays.map((h) => h.day));
    const { rows: leaves } = await client.query<{ id: string; start: string; end: string }>(
      `SELECT employee_id AS id, start_date AS start, end_date AS "end" FROM leave_requests
        WHERE status = 'approuve' AND employee_id = ANY($1) AND start_date <= $3 AND end_date >= $2`,
      [ids, from, to],
    );
    // Une journée sans aucun pointage reçu est une panne ou un fichier manquant, pas une absence générale.
    const { rows: covered } = await client.query<{ day: string }>(
      `SELECT DISTINCT at::date AS day FROM punches WHERE source <> 'application' AND at >= $1::date AND at < $2::date + 1`, [from, to],
    );
    const known = new Set(covered.map((c) => c.day));
    const { rows: punches } = await client.query<{ id: string; at: number }>(
      `SELECT employee_id AS id, floor(extract(epoch FROM at) / 60)::int AS at FROM punches
        WHERE employee_id = ANY($1) AND at >= $2::date - 1 AND at < $3::date + 3 ORDER BY at`,
      [ids, from, to],
    );
    const { rows: seen } = await client.query<{ id: string; first: string; last: string }>(
      `SELECT employee_id AS id, min(at)::date AS first, max(at)::date AS last FROM punches
        WHERE employee_id = ANY($1) AND source <> 'application' GROUP BY employee_id`,
      [ids],
    );
    const use = new Map(seen.map((s) => [s.id, s]));
    const punchesOf = Map.groupBy(punches, (p) => p.id);
    const leavesOf = Map.groupBy(leaves, (l) => l.id);

    const results: (DayResult & { id: string; day: string })[] = [];
    for (const person of people) {
      const own = punchesOf.get(person.id) ?? [];
      // Une personne qui ne pointe que dans l'application garde ses saisies telles quelles.
      if (!person.tracked) continue;
      // Pas d'absence avant le premier pointage de la personne, ni après le dernier si elle n'a plus de numéro.
      const { first = '9999', last = '' } = use.get(person.id) ?? {};
      let i = 0;
      for (let day = from; day <= to; day = addDays(day, 1)) {
        const shift = shiftOn(person.id, day);
        const opens = cut(shiftOn(person.id, addDays(day, -1)), addDays(day, -1), shift);
        const closes = cut(shift, day, shiftOn(person.id, addDays(day, 1)));
        while (i < own.length && own[i]!.at < opens) i++;
        const mine: number[] = [];
        while (i < own.length && own[i]!.at < closes) mine.push(own[i++]!.at);
        if (day < person.hireDate || (person.departureDate && day > person.departureDate)) continue;
        const onLeave = leavesOf.get(person.id)?.some((l) => l.start <= day && day <= l.end) ?? false;
        const result = computeDay({
          day, shift, punches: mine, now: instantNow, cut: closes,
          expected: shift.days.includes(weekday(day)) && !off.has(day) && !onLeave,
          canBeAbsent: settings.markAbsent && person.isActive && known.has(day) && day > first && (person.hasClockId || day <= last),
        }, settings);
        if (result) results.push({ ...result, id: person.id, day });
      }
    }

    const column = (pick: (r: (typeof results)[number]) => unknown) => results.map(pick);
    await client.query(
      `DELETE FROM attendance a WHERE a.source = 'pointeuse' AND a.employee_id = ANY($1) AND a.day BETWEEN $2 AND $3
          AND NOT EXISTS (SELECT 1 FROM unnest($4::uuid[], $5::date[]) AS r(id, day) WHERE r.id = a.employee_id AND r.day = a.day)`,
      [ids, from, to, column((r) => r.id), column((r) => r.day)],
    );
    await client.query(
      `INSERT INTO attendance (employee_id, day, status, check_in, check_out, worked_minutes, late_minutes, early_minutes, incomplete, source)
       SELECT *, 'pointeuse' FROM unnest($1::uuid[], $2::date[], $3::attendance_status[], $4::time[], $5::time[], $6::int[], $7::int[], $8::int[], $9::boolean[])
       ON CONFLICT (employee_id, day) DO UPDATE
         SET status = excluded.status, check_in = excluded.check_in, check_out = excluded.check_out, worked_minutes = excluded.worked_minutes,
             late_minutes = excluded.late_minutes, early_minutes = excluded.early_minutes, incomplete = excluded.incomplete, source = excluded.source
       WHERE attendance.source <> 'manuel' AND attendance.status <> 'teletravail'`,
      [column((r) => r.id), column((r) => r.day), column((r) => r.status), column((r) => r.checkIn), column((r) => r.checkOut),
        column((r) => r.worked), column((r) => r.late), column((r) => r.early), column((r) => r.incomplete)],
    );
  });
}

/** Garde le pointage fait dans l'application, pour qu'il compte avec ceux de la pointeuse. */
export async function recordAppPunch(db: Db, employeeId: string): Promise<void> {
  const { day, time } = now();
  await db.query(
    `INSERT INTO punches (pin, at, employee_id, source)
     SELECT matricule, $2::timestamp, id, 'application' FROM employees WHERE id = $1 ON CONFLICT DO NOTHING`,
    [employeeId, `${day}T${time}:00`],
  );
}

/**
 * Associe une personne à son numéro. Les pointages déjà attribués à quelqu'un ne changent pas de main,
 * sauf `release` : l'ancien numéro était une erreur, ses pointages redeviennent sans employé.
 */
export async function setClockId(client: pg.PoolClient, employeeId: string, clockId: string | null, release: boolean): Promise<void> {
  try {
    await client.query('UPDATE employees SET clock_id = $2 WHERE id = $1', [employeeId, clockId]);
  } catch (error) {
    if ((error as { code?: string }).code === '23505') throw new HttpError(409, 'Ce numéro est déjà associé à un autre employé.');
    throw error;
  }
  if (release) {
    await client.query(
      `UPDATE punches p SET employee_id = NULL FROM employees e
        WHERE e.id = $1 AND p.employee_id = e.id AND p.source <> 'application' AND p.pin <> e.matricule AND p.pin IS DISTINCT FROM $2`,
      [employeeId, clockId],
    );
  }
  if (clockId) await client.query('UPDATE punches SET employee_id = $1 WHERE pin = $2 AND employee_id IS NULL', [employeeId, clockId]);
}
