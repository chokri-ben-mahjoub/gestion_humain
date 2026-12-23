// Données de démonstration, pour le développement uniquement. Mot de passe commun : DEMO_PASSWORD.
import bcrypt from 'bcryptjs';
import { newPassword } from '../validation.js';
import { addDemo } from './demo.js';
import { createPool, transaction } from './pool.js';

const hash = await bcrypt.hash(newPassword.parse(process.env.DEMO_PASSWORD), 12);
const pool = createPool();

try {
  const count = await transaction(pool, async (client) => {
    if ((await client.query('SELECT 1 FROM employees LIMIT 1')).rowCount) {
      throw new Error('La base contient déjà des données : démonstration non ajoutée.');
    }
    const { rows: [hr] } = await client.query(`INSERT INTO departments (name) VALUES ('Ressources humaines') RETURNING id`);
    const { rows } = await client.query(
      `INSERT INTO employees (first_name, last_name, email, phone, job_title, department_id, role, hire_date,
                              password_hash, must_change_password, salary)
       VALUES ('Nadia', 'Admin', 'nadia.admin@demo.test', '+216 20 000 100', 'Responsable RH', $1, 'admin_rh',
               current_date - 400, $2, false, 3500) RETURNING id`,
      [hr.id, hash],
    );
    return 1 + await addDemo(client, rows[0].id, hash);
  });
  console.log(`Démonstration ajoutée : ${count} personnes (nadia.admin@demo.test, karim.trabelsi@demo.test, sami.gharbi@demo.test).`);
} finally {
  await pool.end();
}
