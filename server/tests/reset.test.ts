import bcrypt from 'bcryptjs';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';
import { migrate } from '../src/db/migrate.js';
import { createPool } from '../src/db/pool.js';

// Base à part : la réinitialisation effacerait les données des autres tests.
const url = new URL(config.databaseUrl());
url.pathname = '/rh_test_reset';
const PASSWORD = 'motdepasse-de-test';
let pool: pg.Pool;
let app: ReturnType<typeof createApp>;
let adminId: string;
let token: string;

const count = async (table: string) => (await pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n as number;
const reset = (body: object, bearer = token) =>
  request(app).post('/api/users/reset').set('Authorization', `Bearer ${bearer}`).send(body);

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: config.databaseUrl() });
  await admin.connect();
  await admin.query('DROP DATABASE IF EXISTS rh_test_reset WITH (FORCE)');
  await admin.query('CREATE DATABASE rh_test_reset');
  await admin.end();
  await migrate(url.href);
  pool = createPool(url.href);
  app = createApp(pool);
  const { rows: [department] } = await pool.query(`INSERT INTO departments (name) VALUES ('Ventes') RETURNING id`);
  const { rows } = await pool.query(
    `INSERT INTO employees (first_name, last_name, email, job_title, role, hire_date, password_hash, must_change_password, department_id)
     VALUES ('Ada', 'Admin', 'admin@test.fr', 'RH', 'admin_rh', '2024-01-01', $1, false, $2) RETURNING id`,
    [await bcrypt.hash(PASSWORD, 4), department.id],
  );
  adminId = rows[0].id;
  token = (await request(app).post('/api/auth/login').send({ email: 'admin@test.fr', password: PASSWORD })).body.accessToken;
  const created = await request(app).post('/api/employees').set('Authorization', `Bearer ${token}`).send({
    firstName: 'Test', lastName: 'Membre', email: 'membre@test.fr', jobTitle: 'Poste', role: 'employe',
    contract: 'cdi', hireDate: '2025-01-01', annualLeaveDays: 10,
  });
  expect(created.status).toBe(201);
  await pool.query(
    `INSERT INTO leave_requests (employee_id, type, start_date, end_date, days)
     VALUES ($1, 'conge_paye', '2027-06-07', '2027-06-08', 2)`, [created.body.id],
  );
  await pool.query(`INSERT INTO holidays (day, name) VALUES ('2027-01-01', 'Nouvel an')`);
});
afterAll(() => pool.end());

describe('réinitialisation des données', () => {
  it('exige le rôle RH, le mot de passe et le mot VIDER', async () => {
    expect((await request(app).post('/api/users/reset').send({ password: PASSWORD, confirmation: 'VIDER' })).status).toBe(401);
    expect((await reset({ password: PASSWORD, confirmation: 'vider' })).status).toBe(400);
    expect((await reset({ password: 'mauvais', confirmation: 'VIDER' })).status).toBe(400);
    expect(await count('employees')).toBe(2);
    expect(await count('leave_requests')).toBe(1);
  });

  it('efface tout sauf le compte de l’administrateur et les réglages', async () => {
    expect(await count('action_log')).toBeGreaterThan(0);
    expect((await reset({ password: PASSWORD, confirmation: 'VIDER' })).status).toBe(204);
    const { rows } = await pool.query('SELECT id, department_id FROM employees');
    expect(rows).toEqual([{ id: adminId, department_id: null }]);
    for (const table of ['departments', 'leave_requests', 'action_log', 'contracts']) expect(await count(table)).toBe(0);
    expect(await count('holidays')).toBe(1);
    expect((await request(app).get('/api/users').set('Authorization', `Bearer ${token}`)).status).toBe(200);
  });

  it('charge la démonstration une seule fois, avec le mot de passe de l’administrateur', async () => {
    const demo = (body: object) => request(app).post('/api/users/demo').set('Authorization', `Bearer ${token}`).send(body);
    expect((await demo({ password: 'mauvais' })).status).toBe(400);
    const added = await demo({ password: PASSWORD });
    expect(added.status).toBe(201);
    expect(added.body.people).toBe(9);
    expect(await count('employees')).toBe(10);
    expect(await count('contracts')).toBe(9);
    expect(await count('attendance')).toBeGreaterThan(0);
    const karim = await request(app).post('/api/auth/login').send({ email: 'karim.trabelsi@demo.test', password: PASSWORD });
    expect(karim.status).toBe(200);
    expect((await demo({ password: PASSWORD })).status).toBe(409);
  });
});
