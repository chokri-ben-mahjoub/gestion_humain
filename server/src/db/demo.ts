import type pg from 'pg';
import { now } from '../clock.js';
import { workingDays } from '../days.js';

const day = (offset: number) => new Date(Date.parse(now().day) + offset * 86_400_000).toISOString().slice(0, 10);

/** [prénom, nom, poste, service, rôle, rang du responsable ; -1 : l'administrateur] */
const people: [string, string, string, string, 'manager' | 'employe', number][] = [
  ['Karim', 'Trabelsi', 'Chef de projet', 'Technique', 'manager', -1],
  ['Leïla', 'Ben Salah', 'Directrice commerciale', 'Commercial', 'manager', -1],
  ['Sami', 'Gharbi', 'Développeur', 'Technique', 'employe', 0],
  ['Ines', 'Mansour', 'Développeuse', 'Technique', 'employe', 0],
  ['Youssef', 'Haddad', 'Technicien support', 'Technique', 'employe', 0],
  ['Amira', 'Jlassi', 'Commerciale', 'Commercial', 'employe', 1],
  ['Mehdi', 'Chaabane', 'Commercial', 'Commercial', 'employe', 1],
  ['Rim', 'Ferchichi', 'Comptable', 'Finance', 'employe', -1],
  ['Omar', 'Zouari', 'Stagiaire', 'Technique', 'employe', 0],
];

/** Adresse de démonstration : « karim.trabelsi@demo.test ». */
export const demoEmail = (first: string, last: string) =>
  `${`${first}.${last}`.normalize('NFD').replace(/\p{M}|\s/gu, '').toLowerCase()}@demo.test`;

/** Neuf personnes avec contrats, salaires, congés et trois semaines de présences, sous l'administrateur `adminId`. */
export async function addDemo(client: pg.PoolClient, adminId: string, passwordHash: string): Promise<number> {
  const departments = new Map<string, string>();
  for (const name of new Set(people.map((p) => p[3]))) {
    const found = await client.query('SELECT id FROM departments WHERE lower(name) = lower($1)', [name]);
    const { rows } = found.rowCount ? found : await client.query('INSERT INTO departments (name) VALUES ($1) RETURNING id', [name]);
    departments.set(name, rows[0].id);
  }
  const ids: string[] = [];
  for (const [i, [first, last, job, department, role, manager]] of people.entries()) {
    const hired = day(-375 + i * 25);
    const { rows } = await client.query(
      `INSERT INTO employees (first_name, last_name, email, phone, job_title, department_id, manager_id, role,
                              contract, hire_date, password_hash, must_change_password, salary)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, false, $12) RETURNING id`,
      [first, last, demoEmail(first, last), `+216 20 000 ${String(101 + i)}`, job, departments.get(department),
        manager === -1 ? adminId : ids[manager], role, job === 'Stagiaire' ? 'stage' : 'cdi', hired, passwordHash,
        role === 'manager' ? 3000 : job === 'Stagiaire' ? 600 : 1800],
    );
    ids.push(rows[0].id);
    // Trois échéances proches : fin de stage, fin de CDD et fin d'essai.
    const type = job === 'Stagiaire' ? 'stage' : last === 'Jlassi' ? 'cdd' : 'cdi';
    await client.query(
      'INSERT INTO contracts (employee_id, type, start_date, end_date, trial_end) VALUES ($1, $2, $3, $4, $5)',
      [rows[0].id, type, hired, type === 'stage' ? day(12) : type === 'cdd' ? day(-3) : null,
        last === 'Ferchichi' ? day(20) : null],
    );
  }
  const leaves: [number, string, number, number, string][] = [
    [3, 'conge_paye', 0, 3, 'approuve'], [5, 'conge_paye', 7, 11, 'en_attente'],
    [2, 'exceptionnel', 14, 15, 'en_attente'], [7, 'conge_paye', 3, 8, 'approuve'],
    [0, 'conge_paye', 21, 25, 'en_attente'], [6, 'maladie', -6, -5, 'approuve'],
  ];
  for (const [person, type, from, to, status] of leaves) {
    const days = workingDays(day(from), day(to));
    if (!days || day(from).slice(0, 4) !== day(to).slice(0, 4)) continue;
    await client.query(
      `INSERT INTO leave_requests (employee_id, type, start_date, end_date, days, status, reason, decided_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [ids[person], type, day(from), day(to), days, status, 'Raisons personnelles', status === 'approuve' ? adminId : null],
    );
  }
  // Heures supplémentaires : deux en attente, une acceptée.
  const overtime: [number, number, number, string][] = [[2, -2, 90, 'en_attente'], [5, -4, 120, 'en_attente'], [3, -9, 60, 'approuve']];
  for (const [person, offset, minutes, status] of overtime) {
    await client.query(
      `INSERT INTO overtime_requests (employee_id, day, minutes, reason, status, decided_by, decided_at)
       VALUES ($1, $2, $3, 'Livraison urgente', $4, $5, $6)`,
      [ids[person], day(offset), minutes, status, status === 'approuve' ? adminId : null, status === 'approuve' ? new Date() : null],
    );
  }
  for (let offset = -20; offset <= 0; offset++) {
    if (!workingDays(day(offset), day(offset))) continue;
    for (const [i, id] of ids.entries()) {
      const roll = ((i + 1) * 7 - offset * 3) % 17;
      // Aujourd'hui, deux personnes n'ont pas encore pointé.
      if (offset === 0 && (i === 2 || i === 8)) continue;
      const off = await client.query(
        `SELECT 1 FROM leave_requests WHERE employee_id = $1 AND status = 'approuve' AND $2::date BETWEEN start_date AND end_date`,
        [id, day(offset)],
      );
      if (off.rowCount) continue;
      const status = roll === 0 ? 'absent' : roll === 5 ? 'retard' : roll === 9 ? 'teletravail' : 'present';
      await client.query(
        'INSERT INTO attendance (employee_id, day, status, check_in, check_out) VALUES ($1, $2, $3, $4, $5)',
        [id, day(offset), status, status === 'absent' ? null : status === 'retard' ? '09:40' : '08:30',
          status === 'absent' || offset === 0 ? null : '17:30'],
      );
    }
  }
  return ids.length;
}
