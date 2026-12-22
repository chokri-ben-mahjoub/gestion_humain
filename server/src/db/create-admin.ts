// Crée le premier administrateur RH. Variables : ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_FIRST_NAME, ADMIN_LAST_NAME.
import bcrypt from 'bcryptjs';
import { email, newPassword, personName } from '../validation.js';
import { createPool } from './pool.js';

const address = email.parse(process.env.ADMIN_EMAIL).toLowerCase();
const password = newPassword.parse(process.env.ADMIN_PASSWORD);
const firstName = personName.parse(process.env.ADMIN_FIRST_NAME || 'Admin');
const lastName = personName.parse(process.env.ADMIN_LAST_NAME || 'RH');

const pool = createPool();
try {
  const { rowCount } = await pool.query(
    `INSERT INTO employees (first_name, last_name, email, job_title, role, hire_date, password_hash, must_change_password)
     VALUES ($1, $2, $3, 'Responsable RH', 'admin_rh', current_date, $4, false)
     ON CONFLICT DO NOTHING`,
    [firstName, lastName, address, await bcrypt.hash(password, 12)],
  );
  console.log(rowCount ? 'Administrateur RH créé.' : 'Un compte existe déjà avec cette adresse.');
} finally {
  await pool.end();
}
