// Données de démonstration, pour le développement uniquement. Mot de passe commun : DEMO_PASSWORD.
import bcrypt from 'bcryptjs';
import { now } from '../clock.js';
import { workingDays } from '../days.js';
import { newPassword } from '../validation.js';
import { createPool } from './pool.js';

const hash = await bcrypt.hash(newPassword.parse(process.env.DEMO_PASSWORD), 12);
const pool = createPool();

const day = (offset: number) => new Date(Date.parse(now().day) + offset * 86_400_000).toISOString().slice(0, 10);

/** [prénom, nom, poste, service, rôle, rang du responsable] */
const people: [string, string, string, string, string, number | null][] = [
  ['Nadia', 'Admin', 'Responsable RH', 'Ressources humaines', 'admin_rh', null],
  ['Karim', 'Trabelsi', 'Chef de projet', 'Technique', 'manager', 0],
  ['Leïla', 'Ben Salah', 'Directrice commerciale', 'Commercial', 'manager', 0],
  ['Sami', 'Gharbi', 'Développeur', 'Technique', 'employe', 1],
  ['Ines', 'Mansour', 'Développeuse', 'Technique', 'employe', 1],
  ['Youssef', 'Haddad', 'Technicien support', 'Technique', 'employe', 1],
  ['Amira', 'Jlassi', 'Commerciale', 'Commercial', 'employe', 2],
  ['Mehdi', 'Chaabane', 'Commercial', 'Commercial', 'employe', 2],
  ['Rim', 'Ferchichi', 'Comptable', 'Finance', 'employe', 0],
  ['Omar', 'Zouari', 'Stagiaire', 'Technique', 'employe', 1],
];

try {
  if ((await pool.query('SELECT 1 FROM employees LIMIT 1')).rowCount) {
    throw new Error('La base contient déjà des données : démonstration non ajoutée.');
  }
  const departments = new Map<string, string>();
  for (const name of new Set(people.map((p) => p[3]))) {
    const { rows } = await pool.query('INSERT INTO departments (name) VALUES ($1) RETURNING id', [name]);
    departments.set(name, rows[0].id);
  }
  const ids: string[] = [];
  for (const [i, [first, last, job, department, role, manager]] of people.entries()) {
    const email = `${first}.${last}`.normalize('NFD').replace(/\p{M}|\s/gu, '').toLowerCase();
    const { rows } = await pool.query(
      `INSERT INTO employees (first_name, last_name, email, phone, job_title, department_id, manager_id, role,
                              contract, hire_date, password_hash, must_change_password)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, false) RETURNING id`,
      [first, last, `${email}@demo.test`, `+216 20 000 ${String(100 + i)}`, job, departments.get(department),
        manager === null ? null : ids[manager], role, job === 'Stagiaire' ? 'stage' : 'cdi', day(-400 + i * 25), hash],
    );
    ids.push(rows[0].id);
    // Trois échéances proches : fin de stage, fin de CDD et fin d'essai.
    const type = job === 'Stagiaire' ? 'stage' : last === 'Jlassi' ? 'cdd' : 'cdi';
    await pool.query(
      'INSERT INTO contracts (employee_id, type, start_date, end_date, trial_end) VALUES ($1, $2, $3, $4, $5)',
      [rows[0].id, type, day(-400 + i * 25), type === 'stage' ? day(12) : type === 'cdd' ? day(-3) : null,
        last === 'Ferchichi' ? day(20) : null],
    );
    await pool.query('UPDATE employees SET salary = $2 WHERE id = $1',
      [rows[0].id, role === 'admin_rh' ? 3500 : role === 'manager' ? 3000 : job === 'Stagiaire' ? 600 : 1800]);
  }
  const leaves: [number, string, number, number, string][] = [
    [4, 'conge_paye', 0, 3, 'approuve'], [6, 'conge_paye', 7, 11, 'en_attente'],
    [3, 'exceptionnel', 14, 15, 'en_attente'], [8, 'conge_paye', 3, 8, 'approuve'],
    [1, 'conge_paye', 21, 25, 'en_attente'], [7, 'maladie', -6, -5, 'approuve'],
  ];
  for (const [person, type, from, to, status] of leaves) {
    const days = workingDays(day(from), day(to));
    if (!days || day(from).slice(0, 4) !== day(to).slice(0, 4)) continue;
    await pool.query(
      `INSERT INTO leave_requests (employee_id, type, start_date, end_date, days, status, reason, decided_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [ids[person], type, day(from), day(to), days, status, 'Raisons personnelles', status === 'approuve' ? ids[0] : null],
    );
  }
  for (let offset = -20; offset <= 0; offset++) {
    if (!workingDays(day(offset), day(offset))) continue;
    for (const [i, id] of ids.entries()) {
      const roll = (i * 7 - offset * 3) % 17;
      // Aujourd'hui, deux personnes n'ont pas encore pointé.
      if (offset === 0 && (i === 3 || i === 9)) continue;
      const off = await pool.query(
        `SELECT 1 FROM leave_requests WHERE employee_id = $1 AND status = 'approuve' AND $2::date BETWEEN start_date AND end_date`,
        [id, day(offset)],
      );
      if (off.rowCount) continue;
      const status = roll === 0 ? 'absent' : roll === 5 ? 'retard' : roll === 9 ? 'teletravail' : 'present';
      await pool.query(
        'INSERT INTO attendance (employee_id, day, status, check_in, check_out) VALUES ($1, $2, $3, $4, $5)',
        [id, day(offset), status, status === 'absent' ? null : status === 'retard' ? '09:40' : '08:30',
          status === 'absent' || offset === 0 ? null : '17:30'],
      );
    }
  }
  console.log(`Démonstration ajoutée : ${ids.length} personnes (nadia.admin@demo.test, karim.trabelsi@demo.test, sami.gharbi@demo.test).`);
} finally {
  await pool.end();
}
