import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';
import { migrate } from '../src/db/migrate.js';
import { createPool } from '../src/db/pool.js';
import { workingDays } from '../src/days.js';

const url = new URL(config.databaseUrl());
url.pathname = '/rh_test';
let pool: pg.Pool;
let app: ReturnType<typeof createApp>;

const PASSWORD = 'motdepasse-de-test';
const tokens: Record<string, string> = {};
const ids: Record<string, string> = {};
const as = (who: string) => ({
  get: (path: string) => request(app).get(path).set('Authorization', `Bearer ${tokens[who]}`),
  post: (path: string, body?: object) => request(app).post(path).set('Authorization', `Bearer ${tokens[who]}`).send(body),
  put: (path: string, body: object) => request(app).put(path).set('Authorization', `Bearer ${tokens[who]}`).send(body),
});
const login = (email: string, password = PASSWORD) => request(app).post('/api/auth/login').send({ email, password });
const person = (email: string, extra: object = {}) => ({
  firstName: 'Test', lastName: email.split('@')[0], email, jobTitle: 'Poste', role: 'employe',
  contract: 'cdi', hireDate: '2025-01-01', annualLeaveDays: 10, ...extra,
});

/** Crée une fiche par l'API puis choisit le mot de passe comme à la première connexion. */
async function create(name: string, extra: object = {}) {
  const email = `${name}@test.fr`;
  const created = await as('admin').post('/api/employees', person(email, extra));
  expect(created.status).toBe(201);
  ids[name] = created.body.id;
  const first = await login(email, created.body.temporaryPassword);
  expect(first.body.user.mustChangePassword).toBe(true);
  const changed = await request(app).post('/api/auth/password')
    .set('Authorization', `Bearer ${first.body.accessToken}`)
    .send({ currentPassword: created.body.temporaryPassword, newPassword: PASSWORD });
  tokens[name] = changed.body.accessToken;
}

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: config.databaseUrl() });
  await admin.connect();
  await admin.query('DROP DATABASE IF EXISTS rh_test WITH (FORCE)');
  await admin.query('CREATE DATABASE rh_test');
  await admin.end();
  await migrate(url.href);
  pool = createPool(url.href);
  app = createApp(pool);
  const { rows } = await pool.query(
    `INSERT INTO employees (first_name, last_name, email, job_title, role, hire_date, password_hash, must_change_password)
     VALUES ('Ada', 'Admin', 'admin@test.fr', 'RH', 'admin_rh', '2024-01-01', $1, false) RETURNING id`,
    [await bcrypt.hash(PASSWORD, 4)],
  );
  ids.admin = rows[0].id;
  tokens.admin = (await login('admin@test.fr')).body.accessToken;
  await create('chef', { role: 'manager' });
  await create('membre', { managerId: ids.chef });
  await create('autre');
});
afterAll(() => pool.end());

describe('jours ouvrés', () => {
  it('ignore les week-ends', () => {
    expect(workingDays('2026-03-06', '2026-03-09')).toBe(2);
    expect(workingDays('2026-03-07', '2026-03-08')).toBe(0);
  });
});

describe('droits', () => {
  it('refuse sans connexion', async () => {
    expect((await request(app).get('/api/employees')).status).toBe(401);
  });
  it('limite chaque rôle à son périmètre', async () => {
    expect((await as('membre').get('/api/employees')).status).toBe(403);
    expect((await as('membre').get(`/api/employees/${ids.autre}`)).status).toBe(404);
    expect((await as('membre').get('/api/dashboard')).status).toBe(403);
    const team = await as('chef').get('/api/employees');
    expect(team.body.map((e: { id: string }) => e.id).sort()).toEqual([ids.chef, ids.membre].sort());
    expect((await as('chef').post('/api/employees', person('x@test.fr'))).status).toBe(403);
    expect((await as('admin').get('/api/employees')).body).toHaveLength(4);
  });
  it('recherche sans interpréter les jokers', async () => {
    expect((await as('admin').get('/api/employees?search=membre')).body).toHaveLength(1);
    expect((await as('admin').get('/api/employees?search=%25')).body).toHaveLength(0);
  });
  it('refuse un e-mail en double et une boucle hiérarchique', async () => {
    expect((await as('admin').post('/api/employees', person('MEMBRE@test.fr'))).status).toBe(409);
    const loop = await as('admin').put(`/api/employees/${ids.chef}`,
      person('chef@test.fr', { role: 'manager', managerId: ids.chef }));
    expect(loop.status).toBeGreaterThanOrEqual(400);
  });
});

describe('congés', () => {
  let leave: string;
  const range = { type: 'conge_paye', startDate: '2027-03-01', endDate: '2027-03-05' };
  it('compte les jours et refuse les chevauchements et dépassements', async () => {
    const created = await as('membre').post('/api/leaves', range);
    expect(created.body.days).toBe(5);
    leave = created.body.id;
    expect((await as('membre').post('/api/leaves', range)).status).toBe(409);
    const tooLong = await as('membre').post('/api/leaves',
      { type: 'conge_paye', startDate: '2027-04-05', endDate: '2027-04-16' });
    expect(tooLong.body.message).toContain('Solde insuffisant');
  });
  it('seul le responsable ou les RH valident', async () => {
    const decision = { decision: 'approuve' };
    expect((await as('membre').post(`/api/leaves/${leave}/decision`, decision)).status).toBe(403);
    const own = await as('chef').post('/api/leaves', range);
    expect((await as('chef').post(`/api/leaves/${own.body.id}/decision`, decision)).status).toBe(404);
    expect((await as('chef').get('/api/leaves?scope=equipe')).body[0].canDecide).toBe(true);
    expect((await as('chef').post(`/api/leaves/${leave}/decision`, decision)).status).toBe(204);
    expect((await as('chef').post(`/api/leaves/${leave}/decision`, decision)).status).toBe(409);
    expect((await as('membre').post(`/api/leaves/${leave}/cancel`)).status).toBe(409);
    expect((await as('admin').get('/api/leaves/calendar?month=2027-03')).body).toHaveLength(2);
  });
});

describe('présences', () => {
  it('pointe une seule fois puis clôture', async () => {
    expect((await as('membre').post('/api/attendance/check-in', {})).status).toBe(201);
    expect((await as('membre').post('/api/attendance/check-in', {})).status).toBe(409);
    expect((await as('membre').post('/api/attendance/check-out')).status).toBe(200);
  });
  it('le manager ne saisit que pour son équipe', async () => {
    const entry = { day: '2026-01-05', status: 'absent' };
    expect((await as('chef').put('/api/attendance', { ...entry, employeeId: ids.membre })).status).toBe(204);
    expect((await as('chef').put('/api/attendance', { ...entry, employeeId: ids.autre })).status).toBe(404);
    expect((await as('chef').get('/api/attendance/day?day=2026-01-05')).body.people).toHaveLength(2);
  });
  it('donne les chiffres du tableau de bord', async () => {
    const { body } = await as('admin').get('/api/dashboard');
    expect(body.headcount).toBe(4);
    expect(body.present).toBe(1);
    expect(body.trend).toHaveLength(10);
  });
});

describe('profil et photo', () => {
  const photo = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
  it('chacun modifie son profil et sa photo, pas ceux des autres', async () => {
    expect((await as('membre').put('/api/employees/me/profile', { address: 'Tunis', children: 2 })).status).toBe(204);
    expect((await as('membre').put(`/api/employees/${ids.membre}/photo`, { photo })).status).toBe(204);
    expect((await as('membre').put(`/api/employees/${ids.autre}/photo`, { photo })).status).toBe(403);
    expect((await as('membre').put(`/api/employees/${ids.membre}/photo`,
      { photo: 'data:image/svg+xml;base64,PHN2Zz4=' })).status).toBe(400);
    expect(Object.keys((await as('chef').get('/api/employees/photos')).body)).toEqual([ids.membre]);
    expect((await as('autre').get('/api/employees/photos')).body).toEqual({});
  });
  it('cache les données personnelles au manager', async () => {
    expect((await as('membre').get(`/api/employees/${ids.membre}`)).body.address).toBe('Tunis');
    expect((await as('admin').get(`/api/employees/${ids.membre}`)).body.children).toBe(2);
    const seen = await as('chef').get(`/api/employees/${ids.membre}`);
    expect(seen.body.email).toBe('membre@test.fr');
    expect(seen.body).not.toHaveProperty('address');
  });
});

describe('salaire et documents', () => {
  const pdf = Buffer.from('%PDF-1.4 essai');
  const send = (who: string, owner: string, name: string, content: Buffer) =>
    request(app).post(`/api/documents/employee/${ids[owner]}`).set('Authorization', `Bearer ${tokens[who]}`)
      .set('Content-Type', 'application/octet-stream').set('X-Nom-Fichier', encodeURIComponent(name)).send(content);

  it('réserve le salaire aux RH et à la personne', async () => {
    const sheet = person('membre@test.fr', { managerId: ids.chef, salary: '1850.5' });
    expect((await as('admin').put(`/api/employees/${ids.membre}`, sheet)).status).toBe(204);
    expect((await as('membre').get(`/api/employees/${ids.membre}`)).body.salary).toBe(1850.5);
    expect((await as('chef').get(`/api/employees/${ids.membre}`)).body).not.toHaveProperty('salary');
    await as('membre').put('/api/employees/me/profile', { salary: 9999 });
    expect((await as('admin').get(`/api/employees/${ids.membre}`)).body.salary).toBe(1850.5);
  });
  it('protège les documents', async () => {
    expect((await send('admin', 'membre', 'contrat é.pdf', pdf)).status).toBe(201);
    expect((await send('membre', 'membre', 'faux.pdf', Buffer.from('<script>'))).status).toBe(400);
    expect((await send('membre', 'membre', 'page.html', pdf)).status).toBe(400);
    expect((await send('membre', 'membre', 'gros.pdf', Buffer.concat([pdf, Buffer.alloc(2_100_000)]))).status).toBe(413);
    expect((await send('membre', 'autre', 'x.pdf', pdf)).status).toBe(404);
    const [doc] = (await as('membre').get(`/api/documents/employee/${ids.membre}`)).body;
    expect(doc).toMatchObject({ name: 'contrat é.pdf', canDelete: false });
    const file = await as('membre').get(`/api/documents/${doc.id}`);
    expect(file.headers['content-disposition']).toContain('attachment');
    expect((await as('chef').get(`/api/documents/${doc.id}`)).status).toBe(404);
    const remove = (who: string) => request(app).delete(`/api/documents/${doc.id}`).set('Authorization', `Bearer ${tokens[who]}`);
    expect((await remove('membre')).status).toBe(403);
    expect((await remove('admin')).status).toBe(204);
  });
});

describe('désactivation', () => {
  it('coupe l’accès', async () => {
    await as('admin').put(`/api/employees/${ids.autre}`, person('autre@test.fr', { isActive: false }));
    expect((await as('autre').get('/api/leaves')).status).toBe(403);
  });
});
