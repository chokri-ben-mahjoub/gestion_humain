import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import bcrypt from 'bcryptjs';
import { strFromU8, unzipSync } from 'fflate';
import { createApp } from '../src/app.js';
import { now } from '../src/clock.js';
import { config } from '../src/config.js';
import { migrate } from '../src/db/migrate.js';
import { createPool } from '../src/db/pool.js';
import { workingDays } from '../src/days.js';
import { computePayslip, progressiveTax, type PayInput } from '../src/payroll/compute.js';
import { monthsOfService, propose } from '../src/payroll/settlement.js';
import { DEFAULT_SETTINGS } from '../src/payroll/settings.js';
import { articles, checkDocument, type ContractDocument } from '../src/contracts/pdf.js';
import { buildEntries } from '../src/payroll/accounting.js';
import { paragraphs } from '../src/requests/pdf.js';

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
  it('ignore les jours fériés', () => {
    expect(workingDays('2026-03-16', '2026-03-22', new Set(['2026-03-20', '2026-03-21']))).toBe(4);
  });
});

describe('jour du serveur', () => {
  it('accompagne chaque réponse, même un refus', async () => {
    for (const path of ['/api/health', '/api/employees']) {
      expect((await request(app).get(path)).headers['x-server-day']).toBe(now().day);
    }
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

describe('jours fériés', () => {
  const remove = (who: string, day: string) =>
    request(app).delete(`/api/holidays/${day}`).set('Authorization', `Bearer ${tokens[who]}`);
  const approved = async () => (await as('membre').get('/api/leaves')).body
    .find((l: { startDate: string; status: string }) => l.startDate === '2027-03-01' && l.status === 'approuve').days;

  it('réserve la saisie aux RH et laisse chacun consulter', async () => {
    const holiday = { day: '2027-03-03', name: 'Aïd el-Fitr' };
    for (const who of ['chef', 'membre']) {
      expect((await as(who).post('/api/holidays', holiday)).status).toBe(403);
      expect((await as(who).post('/api/holidays/fixed', { year: 2027 })).status).toBe(403);
      expect((await remove(who, holiday.day)).status).toBe(403);
    }
    expect((await as('admin').post('/api/holidays', holiday)).status).toBe(201);
    expect((await as('admin').post('/api/holidays', holiday)).status).toBe(409);
    expect((await as('membre').get('/api/holidays?year=2027')).body).toEqual([holiday]);
    expect((await as('admin').get('/api/holidays?year=abc')).status).toBe(400);
  });
  it('recompte les congés déjà approuvés, à l’ajout comme au retrait', async () => {
    expect(await approved()).toBe(4);
    expect((await remove('admin', '2027-03-03')).status).toBe(204);
    expect(await approved()).toBe(5);
    expect((await remove('admin', '2027-03-03')).status).toBe(404);
  });
  it('ajoute les fêtes fixes une seule fois et les retire du décompte', async () => {
    expect((await as('admin').post('/api/holidays/fixed', { year: 2027 })).body.added).toBe(8);
    expect((await as('admin').post('/api/holidays/fixed', { year: 2027 })).body.added).toBe(0);
    // Le 9 avril 2027 est un vendredi.
    const request = { type: 'exceptionnel', endDate: '2027-04-09' };
    expect((await as('autre').post('/api/leaves', { ...request, startDate: '2027-04-09' })).status).toBe(400);
    expect((await as('autre').post('/api/leaves', { ...request, startDate: '2027-04-08' })).body.days).toBe(1);
  });
  it('accepte un congé entièrement couvert par un férié ajouté ensuite', async () => {
    const day = '2027-06-02';
    expect((await as('autre').post('/api/leaves', { type: 'conge_paye', startDate: day, endDate: day })).body.days).toBe(1);
    expect((await as('admin').post('/api/holidays', { day, name: 'Fête' })).status).toBe(201);
    const mine = (await as('autre').get('/api/leaves')).body;
    expect(mine.find((l: { startDate: string }) => l.startDate === day).days).toBe(0);
  });
  it('transmet le férié à la feuille du jour et à la paie', async () => {
    expect((await as('admin').post('/api/holidays', { day: '2026-04-09', name: 'Martyrs' })).status).toBe(201);
    expect((await as('chef').get('/api/attendance/day?day=2026-04-09')).body.holiday).toBe('Martyrs');
    expect((await as('admin').get(`/api/payroll/${ids.membre}/2026-04`)).body.payslip.counts.holidayDays).toBe(1);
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

describe('calcul de paie', () => {
  // Juin 2026 : 22 jours ouvrés, le 1er est un lundi.
  const input = (extra: Partial<PayInput> = {}): PayInput => ({
    month: '2026-06', today: '2026-07-01', baseSalary: 2200, hireDate: '2020-01-01', departureDate: null, married: false, children: 0,
    attendance: [], leaves: [], items: [], loans: [], expenses: [], holidays: [], ...extra,
  });
  const at = (day: string, status = 'present', checkIn: string | null = '08:00', checkOut: string | null = '17:00') =>
    ({ day, status, checkIn, checkOut });

  it('applique le barème par tranches', () => {
    expect(progressiveTax(12000, DEFAULT_SETTINGS.tax.brackets)).toBe(1250);
  });
  it('calcule un mois complet', () => {
    const slip = computePayslip(input(), DEFAULT_SETTINGS);
    expect(slip.gross).toBe(2200);
    expect(slip.contributions[0].amount).toBe(212.96);
    // Annuel : 23844,48 - 2000 = 21844,48 ; impôt 3803,344 ; solidarité 109,222.
    expect(slip.taxes.map((t) => t.amount)).toEqual([316.945, 9.102]);
    expect(slip.net).toBe(1660.993);
  });
  it('double la contribution de solidarité à partir de janvier 2027', () => {
    const rate = (month: string) => computePayslip(input({ month, today: '2027-02-01' }), DEFAULT_SETTINGS).taxes[1];
    expect(rate('2026-12')).toMatchObject({ detail: '0,5 %', amount: 9.102 });
    expect(rate('2027-01')).toMatchObject({ detail: '1 %', amount: 18.204 });
  });
  it('équilibre l’écriture du comptable', () => {
    const slip = computePayslip(input({
      items: [{ kind: 'prime', label: 'Panier', amount: 60, taxable: false }, { kind: 'retenue', label: 'Casse', amount: 25, taxable: false }],
      loans: [{ id: 'a', kind: 'avance', due: 100 }],
      expenses: [{ id: 'b', category: 'repas', day: '2026-06-02', amount: 12.5 }],
    }), DEFAULT_SETTINGS);
    const entries = buildEntries([{ payslip: slip }, { payslip: slip }] as never);
    const sum = (side: 'debit' | 'credit') => Math.round(entries.reduce((s, e) => s + (e[side] ?? 0), 0) * 1000) / 1000;
    expect(sum('debit')).toBe(sum('credit'));
    expect(entries).toContainEqual({ account: '421', label: 'Avances et prêts remboursés', debit: null, credit: 200 });
    expect(entries).toContainEqual({ account: 'À affecter', label: 'Autres retenues', debit: null, credit: 50 });
    expect(entries).toContainEqual({ account: '425', label: 'Net à payer au personnel', debit: null, credit: Math.round(slip.net * 2000) / 1000 });
  });
  it('compte heures supplémentaires, week-end, absences et congé sans solde', () => {
    const slip = computePayslip(input({
      attendance: [
        at('2026-06-01', 'present', '08:00', '19:00'), at('2026-06-02', 'present', '08:00', '17:10'),
        at('2026-06-06', 'present', '08:00', '12:00'), at('2026-06-03', 'absent', null, null),
        at('2026-06-04', 'absent', null, null),
      ],
      leaves: [
        { type: 'conge_paye', startDate: '2026-06-04', endDate: '2026-06-04' },
        { type: 'sans_solde', startDate: '2026-06-08', endDate: '2026-06-09' },
      ],
    }), DEFAULT_SETTINGS);
    expect(slip.counts).toMatchObject({ overtimeHours: 2, weekendHours: 4, absentDays: 1, unpaidDays: 2 });
    expect(slip.earnings.map((l) => l.amount)).toEqual([2200, -100, -200, 44.424, 101.54]);
  });
  it('ne paie que les heures validées quand la paie le demande', () => {
    const attendance = [at('2026-06-01', 'present', '08:00', '19:00'), at('2026-06-06', 'present', '08:00', '12:00')];
    const overtime = [{ day: '2026-06-02', minutes: 90 }, { day: '2026-06-13', minutes: 120 }];
    const slip = computePayslip(input({ attendance, overtime }), DEFAULT_SETTINGS);
    expect(slip.counts).toMatchObject({ overtimeHours: 1.5, weekendHours: 2 });
    expect(computePayslip(input({ attendance, overtime: [] }), DEFAULT_SETTINGS).counts).toMatchObject({ overtimeHours: 0, weekendHours: 0 });
  });
  it('paie le jour férié et majore les heures travaillées', () => {
    // Lundi 1er travaillé, mardi 2 noté absent, mercredi 3 dans un congé sans solde ; samedi 6 férié et travaillé.
    const slip = computePayslip(input({
      holidays: ['2026-06-01', '2026-06-02', '2026-06-03', '2026-06-06'],
      attendance: [at('2026-06-01', 'retard'), at('2026-06-02', 'absent', null, null), at('2026-06-06', 'present', '08:00', '12:00')],
      leaves: [{ type: 'sans_solde', startDate: '2026-06-03', endDate: '2026-06-04' }],
    }), DEFAULT_SETTINGS);
    expect(slip.counts).toMatchObject({
      holidayDays: 3, holidayHours: 8, weekendHours: 4, absentDays: 0, unpaidDays: 1, lateDays: 0, overtimeHours: 0, missingDays: 18,
    });
    expect(slip.earnings.map((l) => l.amount)).toEqual([2200, -100, 101.54, 101.54]);
  });
  it('ne paie pas un férié au milieu d’un mois entièrement sans solde ou avant l’embauche', () => {
    const holidays = ['2026-06-10'];
    const leaves = [{ type: 'sans_solde', startDate: '2026-06-01', endDate: '2026-06-30' }];
    expect(computePayslip(input({ holidays, leaves }), DEFAULT_SETTINGS).gross).toBe(0);
    expect(computePayslip(input({ holidays, hireDate: '2026-07-01' }), DEFAULT_SETTINGS).gross).toBe(0);
  });
  it('arrête la paie au départ', () => {
    // Départ le vendredi 19 : 7 jours ouvrés non travaillés, dont un férié ; l'absence du 25 ne compte plus.
    const slip = computePayslip(input({
      departureDate: '2026-06-19', holidays: ['2026-06-24'], attendance: [at('2026-06-25', 'absent', null, null)],
    }), DEFAULT_SETTINGS);
    expect(slip.earnings.map((l) => [l.label, l.amount])).toEqual([['Salaire de base', 2200], ['Après la date de départ', -700]]);
    expect(slip.counts.absentDays).toBe(0);
    expect(computePayslip(input({ departureDate: '2026-05-31' }), DEFAULT_SETTINGS).gross).toBe(0);
  });
  it('retient les mensualités sans rendre le net négatif', () => {
    const loans: PayInput['loans'] = [{ id: 'a', kind: 'avance', due: 1000 }, { id: 'b', kind: 'pret', due: 1000 }, { id: 'c', kind: 'pret', due: 5 }];
    const slip = computePayslip(input({ loans }), DEFAULT_SETTINGS);
    expect(slip.repayments).toEqual([{ loanId: 'a', amount: 1000 }, { loanId: 'b', amount: 660.993 }]);
    expect(slip.net).toBe(0);
  });
  it('ajoute les frais au net seulement, sans qu’un prêt les absorbe', () => {
    const expenses: PayInput['expenses'] = [{ id: 'x', category: 'repas', day: '2026-06-03', amount: 45.5 }];
    const slip = computePayslip(input({ expenses }), DEFAULT_SETTINGS);
    expect(slip).toMatchObject({ gross: 2200, net: 1706.493, employerCost: computePayslip(input(), DEFAULT_SETTINGS).employerCost });
    expect(slip.reimbursements).toEqual([{ expenseId: 'x', label: 'Repas', detail: '03/06/2026', amount: 45.5 }]);
    expect(computePayslip(input({ expenses, loans: [{ id: 'a', kind: 'pret', due: 5000 }] }), DEFAULT_SETTINGS))
      .toMatchObject({ net: 45.5, repayments: [{ amount: 1660.993 }] });
  });
  it('n’impose qu’une fois une indemnité exceptionnelle', () => {
    const usual = computePayslip(input(), DEFAULT_SETTINGS);
    const prime = { kind: 'prime' as const, label: 'Indemnité', amount: 1000, taxable: true };
    const slip = computePayslip(input({ items: [{ ...prime, exceptional: true }] }), DEFAULT_SETTINGS);
    // 1000 - 9,68 % = 903,2 de plus dans la tranche à 30 % (au-delà de 20000) et 0,5 % de solidarité.
    expect(slip.taxes[0].amount - usual.taxes[0].amount).toBeCloseTo(903.2 * 0.3, 2);
    expect(slip.taxes[1].amount - usual.taxes[1].amount).toBeCloseTo(903.2 * 0.005, 2);
    expect(computePayslip(input({ items: [prime] }), DEFAULT_SETTINGS).taxes[0].amount).toBeGreaterThan(slip.taxes[0].amount);
  });
  it('propose le solde de tout compte', () => {
    expect(monthsOfService('2024-01-15', '2026-01-14')).toBe(24);
    expect(monthsOfService('2024-01-15', '2026-01-13')).toBe(23);
    expect(monthsOfService('2026-01-31', '2026-02-27')).toBe(1);
    const base = {
      hireDate: '2024-01-01', departureDate: '2026-06-30', reason: 'licenciement', contract: 'cdi', annualLeaveDays: 24,
      baseSalary: 2200, leaves: [{ startDate: '2026-06-29', endDate: '2026-07-03' }], holidays: new Set<string>(),
    };
    // 181 jours sur 365 : 11,9 acquis, 2 pris avant le départ ; 30 mois à 100 par jour.
    expect(propose(base, DEFAULT_SETTINGS)).toEqual({ accrued: 11.9, taken: 2, months: 30, severance: 3000, leaveDays: 10 });
    expect(propose({ ...base, hireDate: '2010-01-01' }, DEFAULT_SETTINGS).severance).toBe(6600);
    expect(propose({ ...base, reason: 'demission' }, DEFAULT_SETTINGS).severance).toBe(0);
    expect(propose({ ...base, contract: 'freelance' }, DEFAULT_SETTINGS)).toMatchObject({ leaveDays: 0, severance: 0 });
  });
  it('ajoute primes et retenues', () => {
    const slip = computePayslip(input({ items: [
      { kind: 'prime', label: 'Transport', amount: 100, taxable: false },
      { kind: 'retenue', label: 'Avance', amount: 50, taxable: false },
    ] }), DEFAULT_SETTINGS);
    expect(slip.gross).toBe(2200);
    expect(slip.net).toBe(1710.993);
  });
  it('ne descend jamais sous zéro pour un mois non travaillé', () => {
    const slip = computePayslip(input({ hireDate: '2026-07-01' }), DEFAULT_SETTINGS);
    expect(slip.gross).toBe(0);
    expect(slip.net).toBe(0);
  });
});

describe('paie', () => {
  const path = () => `/api/payroll/${ids.membre}/2026-06`;
  it('réserve la gestion aux RH', async () => {
    for (const who of ['chef', 'membre']) {
      expect((await as(who).get('/api/payroll?month=2026-06')).status).toBe(403);
      expect((await as(who).get('/api/payroll/settings')).status).toBe(403);
      expect((await as(who).put(`/api/payroll/salary/${ids.membre}`, { baseSalary: 9 })).status).toBe(403);
    }
  });
  it('valide une fiche figée, téléchargeable par son seul destinataire', async () => {
    expect((await as('admin').post(`${path()}/validate`)).status).toBe(400);
    expect((await as('admin').put(`/api/payroll/salary/${ids.membre}`, { baseSalary: 2200 })).status).toBe(204);
    const item = { employeeId: ids.membre, month: '2026-06', kind: 'prime', label: 'Objectifs', amount: 100 };
    expect((await as('admin').post('/api/payroll/items', item)).status).toBe(201);
    expect((await as('membre').get(`${path()}/pdf`)).status).toBe(404);
    expect((await as('admin').post(`${path()}/validate`)).status).toBe(204);
    expect((await as('admin').post(`${path()}/validate`)).status).toBe(409);
    expect((await as('admin').post('/api/payroll/items', item)).status).toBe(409);

    const before = (await as('admin').get(path())).body.payslip.net;
    const settings = (await as('admin').get('/api/payroll/settings')).body;
    settings.contributions[0].employeeRate = 20;
    expect((await as('admin').put('/api/payroll/settings', settings)).status).toBe(204);
    expect((await as('admin').get(path())).body.payslip.net).toBe(before);
    expect((await as('admin').get(`/api/payroll/${ids.membre}/2026-05`)).body.payslip.contributions[0].amount).toBe(440);

    expect((await as('membre').get('/api/payroll/me')).body).toEqual([{ month: '2026-06', net: before, currency: 'DT', settlement: false }]);
    const pdf = await as('membre').get(`${path()}/pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.body.subarray(0, 5).toString()).toBe('%PDF-');
    expect((await as('chef').get(`${path()}/pdf`)).status).toBe(404);
  });
  it('refuse un barème incohérent', async () => {
    const settings = (await as('admin').get('/api/payroll/settings')).body;
    settings.tax.brackets = [{ upTo: 100, rate: 0 }];
    expect((await as('admin').put('/api/payroll/settings', settings)).status).toBe(400);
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

describe('avances et prêts', () => {
  const list = async (who: string, scope = 'miennes') => (await as(who).get(`/api/loans?scope=${scope}`)).body;
  const slip = (month: string) => `/api/payroll/${ids.emprunt}/${month}`;
  const detail = async (month: string) => (await as('admin').get(slip(month))).body;
  const remove = (who: string, path: string) => request(app).delete(path).set('Authorization', `Bearer ${tokens[who]}`);
  let loan: string;

  it('réserve la décision et la vue d’ensemble aux RH', async () => {
    await create('emprunt', { salary: 2200 });
    expect((await as('emprunt').post('/api/loans', { kind: 'pret', amount: 0 })).status).toBe(400);
    expect((await as('emprunt').post('/api/loans', { kind: 'pret', amount: 50, employeeId: ids.membre })).status).toBe(403);
    loan = (await as('emprunt').post('/api/loans', { kind: 'pret', amount: 500, reason: 'Travaux' })).body.id;
    expect((await as('emprunt').post('/api/loans', { kind: 'avance', amount: 50 })).status).toBe(409);
    const plan = { decision: 'approuve', installment: 200, firstMonth: '2026-04' };
    for (const who of ['chef', 'emprunt']) {
      expect((await as(who).post(`/api/loans/${loan}/decision`, plan)).status).toBe(403);
      expect((await as(who).get('/api/loans?scope=toutes')).status).toBe(403);
    }
    expect(await list('chef')).toEqual([]);
    expect((await as('chef').post(`/api/loans/${loan}/cancel`)).status).toBe(404);
    expect((await as('admin').post(`/api/loans/${loan}/decision`, { decision: 'approuve' })).status).toBe(400);
    expect((await as('admin').post(`/api/loans/${loan}/decision`, { ...plan, installment: 501 })).status).toBe(400);
    expect((await as('admin').post(`/api/loans/${loan}/decision`, plan)).status).toBe(204);
    expect((await as('admin').post(`/api/loans/${loan}/decision`, plan)).status).toBe(409);
    expect((await as('emprunt').post(`/api/loans/${loan}/cancel`)).status).toBe(409);
  });
  it('rembourse à la validation des fiches, et le mois annulé redevient dû', async () => {
    expect((await detail('2026-03')).payslip.repayments).toEqual([]);
    expect(await detail('2026-04')).toMatchObject({ loanBalance: 300, payslip: { repayments: [{ loanId: loan, amount: 200 }] } });
    for (const m of ['2026-04', '2026-05']) expect((await as('admin').post(`${slip(m)}/validate`)).status).toBe(204);
    expect((await list('emprunt'))[0]).toMatchObject({ remaining: 100, repayments: [{ month: '2026-04' }, { month: '2026-05' }] });
    // La dernière mensualité se limite au reste.
    expect(await detail('2026-06')).toMatchObject({ loanBalance: 0, payslip: { repayments: [{ amount: 100 }] } });
    expect((await detail('2026-05')).loanBalance).toBe(100);
    expect((await remove('admin', `${slip('2026-04')}/validate`)).status).toBe(204);
    expect((await list('emprunt'))[0].remaining).toBe(300);
    expect((await as('admin').post(`${slip('2026-04')}/validate`)).status).toBe(204);
  });
  it('accepte un versement direct dans la limite du reste', async () => {
    const pay = (amount: number) => as('admin').post(`/api/loans/${loan}/repayments`, { amount });
    expect((await as('emprunt').post(`/api/loans/${loan}/repayments`, { amount: 10 })).status).toBe(403);
    expect((await pay(100.001)).status).toBe(400);
    expect((await pay(100)).status).toBe(204);
    expect((await detail('2026-06')).payslip.repayments).toEqual([]);
    const [{ remaining, repayments }] = await list('emprunt');
    expect(remaining).toBe(0);
    const direct = repayments.find((r: { month: string | null }) => !r.month).id;
    const withheld = repayments.find((r: { month: string | null }) => r.month).id;
    expect((await remove('admin', `/api/loans/repayments/${withheld}`)).status).toBe(404);
    expect((await remove('admin', `/api/loans/repayments/${direct}`)).status).toBe(204);
    expect((await as('admin').put(`/api/loans/${loan}/plan`, { installment: 40, firstMonth: '2026-07' })).status).toBe(204);
    expect((await detail('2026-06')).payslip.repayments).toEqual([]);
    expect((await detail('2026-07')).payslip.repayments[0].amount).toBe(40);
  });
  it('n’accorde pas trop quand deux mois sont validés en même temps', async () => {
    await as('admin').put(`/api/loans/${loan}/plan`, { installment: 100, firstMonth: '2026-07' });
    const done = await Promise.all(['2026-07', '2026-08'].map((m) => as('admin').post(`${slip(m)}/validate`)));
    expect(done.map((r) => r.status)).toEqual([204, 204]);
    expect((await list('emprunt'))[0].remaining).toBe(0);
  });
  it('laisse les RH annuler un accord jamais remboursé et signale la dernière paie', async () => {
    const make = async () => (await as('admin').post('/api/loans', { kind: 'avance', amount: 3000, employeeId: ids.emprunt })).body.id;
    const plan = { decision: 'approuve', installment: 100, firstMonth: '2026-09' };
    const first = await make();
    expect((await as('admin').post(`/api/loans/${first}/decision`, plan)).status).toBe(204);
    expect((await as('admin').post(`/api/loans/${first}/cancel`)).status).toBe(204);
    expect((await as('admin').post(`/api/loans/${loan}/cancel`)).status).toBe(409);
    await as('admin').post(`/api/loans/${await make()}/decision`, plan);
    await as('admin').put(`/api/contracts/employee/${ids.emprunt}/departure`, { date: '2026-09-30', reason: 'demission' });
    expect(await detail('2026-09')).toMatchObject({ lastPayslip: true, loanBalance: 2900 });
  });
});

describe('contrats et départs', () => {
  const day = (offset: number) => new Date(Date.parse(now().day) + offset * 86_400_000).toISOString().slice(0, 10);
  const contracts = async (who = 'admin') => (await as(who).get(`/api/contracts/employee/${ids.temp}`)).body.contracts;
  const due = async (who: string) => (await as(who).get('/api/dashboard')).body.deadlines
    .map((d: { employeeId: string; kind: string }) => [d.employeeId === ids.temp, d.kind]);
  const remove = (who: string, id: string) =>
    request(app).delete(`/api/contracts/${id}`).set('Authorization', `Bearer ${tokens[who]}`);

  it('exige une date de fin pour un CDD et crée le premier contrat', async () => {
    const cdd = { managerId: ids.chef, contract: 'cdd', hireDate: day(-60) };
    expect((await as('admin').post('/api/employees', person('temp@test.fr', cdd))).status).toBe(400);
    await create('temp', { ...cdd, contractEnd: day(10), trialEnd: day(5) });
    expect(await contracts('temp')).toMatchObject([{ type: 'cdd', startDate: day(-60), endDate: day(10), trialEnd: day(5) }]);
  });
  it('réserve la gestion aux RH et l’historique à la personne', async () => {
    const [{ id }] = await contracts();
    const body = { type: 'cdi', startDate: day(11) };
    for (const who of ['chef', 'temp']) {
      expect((await as(who).post(`/api/contracts/employee/${ids.temp}`, body)).status).toBe(403);
      expect((await as(who).put(`/api/contracts/${id}`, body)).status).toBe(403);
      expect((await as(who).put(`/api/contracts/employee/${ids.temp}/departure`, { date: day(1) })).status).toBe(403);
      expect((await remove(who, id)).status).toBe(403);
    }
    expect((await as('chef').get(`/api/contracts/employee/${ids.temp}`)).status).toBe(404);
  });
  it('annonce les échéances jusqu’au renouvellement', async () => {
    expect(await due('chef')).toEqual([[true, 'essai'], [true, 'fin']]);
    const url = `/api/contracts/employee/${ids.temp}`;
    expect((await as('admin').post(url, { type: 'cdi', startDate: day(10) })).body.message).toBe('Un autre contrat couvre déjà ces dates.');
    expect((await as('admin').post(url, { type: 'cdi', startDate: day(11), trialEnd: day(2) })).status).toBe(400);
    expect((await as('admin').post(url, { type: 'cdi', startDate: day(11) })).status).toBe(201);
    expect(await due('chef')).toEqual([]);
    const seen = (await as('chef').get(`/api/employees/${ids.temp}`)).body;
    expect(seen).toMatchObject({ contract: 'cdd', contractEnd: day(10), departureDate: null });
  });
  it('clôt le contrat sans fin à l’ajout du suivant et garde au moins un contrat', async () => {
    const added = await as('admin').post(`/api/contracts/employee/${ids.temp}`, { type: 'freelance', startDate: day(100) });
    expect((await contracts())[1]).toMatchObject({ type: 'cdi', endDate: day(99) });
    expect((await remove('admin', added.body.id)).status).toBe(204);
    const [cdi, cdd] = await contracts();
    expect((await remove('admin', cdi.id)).status).toBe(204);
    expect((await remove('admin', cdd.id)).status).toBe(409);
  });
  it('modifier la fiche garde le contrat et déplace son début avec l’embauche', async () => {
    const sheet = person('temp@test.fr', { managerId: ids.chef, hireDate: day(-50), salary: 2200 });
    expect((await as('admin').put(`/api/employees/${ids.temp}`, sheet)).status).toBe(204);
    expect(await contracts()).toMatchObject([{ type: 'cdd', startDate: day(-50) }]);
  });
  it('un départ sort la personne de la paie, des présences et des congés', async () => {
    const url = `/api/contracts/employee/${ids.temp}/departure`;
    const paid = async (month: string) => (await as('admin').get(`/api/payroll?month=${month}`)).body
      .some((r: { employeeId: string }) => r.employeeId === ids.temp);
    const headcount = async () => (await as('admin').get('/api/dashboard')).body.headcount;
    const before = await headcount();
    expect((await as('admin').put(url, { date: day(-90), reason: 'demission' })).status).toBe(400);
    expect((await as('admin').put(url, { date: day(-1), reason: 'demission' })).status).toBe(204);
    expect(await due('chef')).toEqual([[true, 'depart']]);
    expect(await headcount()).toBe(before - 1);
    const sheet = (await as('chef').get(`/api/attendance/day?day=${day(0)}`)).body.people;
    expect(sheet.some((p: { employeeId: string }) => p.employeeId === ids.temp)).toBe(false);
    const leave = { type: 'maladie', startDate: day(7), endDate: day(7) };
    expect((await as('temp').post('/api/leaves', leave)).body.message).toBe('Cette période dépasse votre date de départ.');
    // Le mois du départ reste payable une fois le compte désactivé ; les suivants ne le sont plus.
    await as('admin').put(`/api/employees/${ids.temp}`, person('temp@test.fr', { hireDate: day(-50), salary: 2200, isActive: false }));
    expect(await paid(day(-1).slice(0, 7))).toBe(true);
    expect(await paid(day(40).slice(0, 7))).toBe(false);
    const pdf = await as('admin').get(`/api/payroll/${ids.temp}/${day(-1).slice(0, 7)}/pdf`);
    expect(pdf.status).toBe(200);
    expect((await as('admin').put(url, { date: '' })).status).toBe(204);
    expect((await as('admin').get(`/api/contracts/employee/${ids.temp}`)).body.departure).toBe(null);
  });
});

describe('demandes administratives', () => {
  const day = (offset: number) => new Date(Date.parse(now().day) + offset * 86_400_000).toISOString().slice(0, 10);
  const ask = async (who: string, body: object) => (await as(who).post('/api/requests', body)).body.id as string;
  const decide = (who: string, id: string, decision = 'approuve') => as(who).post(`/api/requests/${id}/decision`, { decision });
  const stored = async (id: string) => (await pool.query('SELECT document FROM admin_requests WHERE id = $1', [id])).rows[0].document;

  it('réserve le traitement aux RH et exige le nom de l’entreprise', async () => {
    await create('demandeur', { managerId: ids.chef, salary: 1500, hireDate: day(-30) });
    expect((await as('demandeur').post('/api/requests', { type: 'autre' })).status).toBe(400);
    expect((await as('demandeur').post('/api/requests', { type: 'autre', note: 'x', employeeId: ids.membre })).status).toBe(403);
    const id = await ask('demandeur', { type: 'attestation_travail', note: 'Visa' });
    expect((await as('demandeur').post('/api/requests', { type: 'attestation_travail' })).status).toBe(409);
    for (const who of ['chef', 'demandeur']) {
      expect((await decide(who, id)).status).toBe(403);
      expect((await as(who).get('/api/requests?scope=toutes')).status).toBe(403);
    }
    expect((await as('chef').get('/api/requests')).body).toEqual([]);
    expect((await as('chef').post(`/api/requests/${id}/cancel`)).status).toBe(409);
    expect((await decide('admin', id)).body.message).toContain('nom de l’entreprise');
    const settings = (await as('admin').get('/api/payroll/settings')).body;
    settings.company.name = 'Société Test';
    await as('admin').put('/api/payroll/settings', settings);
    expect((await as('demandeur').get(`/api/requests/${id}/pdf`)).status).toBe(404);
    expect((await decide('admin', id)).status).toBe(204);
    expect((await decide('admin', id)).status).toBe(409);
  });
  it('fige le document et le réserve à la personne et aux RH', async () => {
    const [{ id, reference }] = (await as('demandeur').get('/api/requests')).body;
    expect(reference).toMatch(/^RH-\d{4}-\d{4}$/);
    await as('admin').put(`/api/employees/${ids.demandeur}`,
      person('demandeur@test.fr', { managerId: ids.chef, salary: 1500, hireDate: day(-30), jobTitle: 'Autre poste' }));
    expect(await stored(id)).toMatchObject({ company: { name: 'Société Test' }, employee: { jobTitle: 'Poste' }, contract: { type: 'cdi' } });
    expect(await stored(id)).not.toHaveProperty('salary');
    const pdf = await as('demandeur').get(`/api/requests/${id}/pdf`);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.body.subarray(0, 5).toString()).toBe('%PDF-');
    expect((await as('chef').get(`/api/requests/${id}/pdf`)).status).toBe(404);
    expect((await as('demandeur').post(`/api/requests/${id}/cancel`)).status).toBe(409);
    expect((await as('admin').post(`/api/requests/${id}/cancel`)).status).toBe(204);
    expect((await as('demandeur').get(`/api/requests/${id}/pdf`)).status).toBe(404);
  });
  it('joint les dernières fiches validées à l’attestation de salaire', async () => {
    const id = await ask('membre', { type: 'attestation_salaire' });
    expect((await decide('admin', id)).status).toBe(204);
    const { salary } = await stored(id);
    expect(salary).toMatchObject({ gross: 1850.5, payslips: [{ month: '2026-06' }] });
  });
  it('délivre le certificat de travail seulement après le départ', async () => {
    const id = await ask('demandeur', { type: 'certificat_travail' });
    const leave = (date: string) => as('admin').put(`/api/contracts/employee/${ids.demandeur}/departure`, { date, reason: 'demission' });
    expect((await decide('admin', id)).status).toBe(400);
    await leave(day(3));
    expect((await decide('admin', id)).status).toBe(400);
    await leave(day(-1));
    expect((await decide('admin', id)).status).toBe(204);
    const text = paragraphs(await stored(id))[0];
    expect(text).toContain(`du ${day(-30).split('-').reverse().join('/')} au ${day(-1).split('-').reverse().join('/')}`);
    const other = await ask('demandeur', { type: 'attestation_travail' });
    expect((await decide('admin', other)).body.message).toContain('certificat de travail');
    expect((await decide('admin', other, 'refuse')).status).toBe(204);
  });
});

describe('notifications', () => {
  const day = (offset: number) => new Date(Date.parse(now().day) + offset * 86_400_000).toISOString().slice(0, 10);
  type Item = { id: string; kind: string; read: boolean; day: string; data: Record<string, string> };
  const inbox = async (who: string) => (await as(who).get('/api/notifications')).body as { unread: number; items: Item[] };
  /** Sans les échéances, qui dépendent des autres tests. */
  const seen = async (who: string) => (await inbox(who)).items.filter((n) => n.kind !== 'echeance').map(({ kind, data }): Record<string, string> => ({ kind, ...data }));
  const leave = { type: 'conge_paye', startDate: '2027-06-01', endDate: '2027-06-02' };
  const ask = async (who: string, path: string, body: object) => (await as(who).post(path, body)).body.id as string;

  it('annonce un congé au seul responsable, puis la réponse à la personne', async () => {
    await create('leader', { role: 'manager' });
    await create('equipier', { managerId: ids.leader, salary: 1500 });
    await pool.query('DELETE FROM notifications');
    const id = await ask('equipier', '/api/leaves', leave);
    expect(await seen('leader')).toEqual([{ kind: 'demande', about: 'conge', employee: 'Test equipier', ...leave }]);
    for (const who of ['admin', 'chef', 'equipier']) expect(await seen(who)).toEqual([]);
    await as('leader').post(`/api/leaves/${id}/decision`, { decision: 'approuve' });
    expect(await seen('leader')).toEqual([]);
    expect(await seen('equipier')).toEqual([{ kind: 'decision', about: 'conge', status: 'approuve', ...leave }]);
  });
  it('s’adresse aux RH quand le responsable manque ou ne peut pas valider', async () => {
    await pool.query('DELETE FROM notifications');
    const own = await ask('leader', '/api/leaves', leave);
    expect(await seen('admin')).toMatchObject([{ kind: 'demande', employee: 'Test leader' }]);
    await as('leader').post(`/api/leaves/${own}/cancel`);
    expect(await seen('admin')).toEqual([]);
    await pool.query("UPDATE employees SET is_active = false WHERE id = $1", [ids.leader]);
    await ask('equipier', '/api/leaves', { ...leave, startDate: '2027-06-08', endDate: '2027-06-08' });
    await pool.query("UPDATE employees SET is_active = true WHERE id = $1", [ids.leader]);
    expect(await seen('admin')).toMatchObject([{ kind: 'demande', employee: 'Test equipier' }]);
    expect(await seen('leader')).toEqual([]);
  });
  it('suit les prêts et les demandes administratives jusqu’à l’annulation par les RH', async () => {
    await pool.query('DELETE FROM notifications');
    const loan = await ask('equipier', '/api/loans', { kind: 'avance', amount: 100 });
    const request = await ask('equipier', '/api/requests', { type: 'autre', note: 'Badge' });
    expect((await seen('admin')).map((n) => n.about).sort()).toEqual(['administrative', 'pret']);
    expect(await seen('leader')).toEqual([]);
    await as('admin').post(`/api/loans/${loan}/decision`, { decision: 'approuve', installment: 100, firstMonth: '2027-01' });
    await as('admin').post(`/api/requests/${request}/decision`, { decision: 'refuse' });
    expect(await seen('admin')).toEqual([]);
    expect(await seen('equipier')).toEqual(expect.arrayContaining([
      { kind: 'decision', about: 'pret', type: 'avance', status: 'approuve' },
      { kind: 'decision', about: 'administrative', type: 'autre', status: 'refuse' }]));
    await as('admin').post(`/api/loans/${loan}/cancel`);
    const loans = (await seen('equipier')).filter((n) => n.about === 'pret');
    expect(loans).toEqual([{ kind: 'decision', about: 'pret', type: 'avance', status: 'annule' }]);
  });
  it('n’avertit pas celui qui agit pour lui-même ou saisit pour un autre', async () => {
    await pool.query('DELETE FROM notifications');
    const id = await ask('admin', '/api/leaves', leave);
    expect((await as('admin').post(`/api/leaves/${id}/decision`, { decision: 'approuve' })).status).toBe(204);
    await ask('admin', '/api/loans', { kind: 'pret', amount: 100, employeeId: ids.equipier });
    expect(await seen('admin')).toEqual([]);
  });
  it('annonce la fiche de paie, et la retire si la validation est annulée', async () => {
    await pool.query('DELETE FROM notifications');
    const url = `/api/payroll/${ids.equipier}/2026-03/validate`;
    expect((await as('admin').post(url)).status).toBe(204);
    expect(await seen('equipier')).toEqual([{ kind: 'paie', month: '2026-03' }]);
    expect((await request(app).delete(url).set('Authorization', `Bearer ${tokens.admin}`)).status).toBe(204);
    expect(await seen('equipier')).toEqual([]);
  });
  it('suit les échéances de l’équipe jusqu’à leur règlement', async () => {
    const due = async (who: string) => (await inbox(who)).items
      .filter((n) => n.kind === 'echeance' && n.data.employeeId === ids.equipier).map((n) => [n.data.kind, n.read]);
    const url = `/api/contracts/employee/${ids.equipier}/departure`;
    await as('admin').put(url, { date: day(9), reason: 'demission' });
    for (const who of ['admin', 'leader']) expect(await due(who)).toEqual([['depart', false]]);
    for (const who of ['chef', 'equipier']) expect(await due(who)).toEqual([]);
    await as('leader').post('/api/notifications/read', {});
    // Relire ne recrée pas l'échéance déjà lue.
    expect(await due('leader')).toEqual([['depart', true]]);
    await as('admin').put(url, { date: '' });
    for (const who of ['admin', 'leader']) expect(await due(who)).toEqual([]);
  });
  it('chacun ne lit et ne marque que les siennes', async () => {
    await pool.query('DELETE FROM notifications');
    expect((await request(app).get('/api/notifications')).status).toBe(401);
    for (const month of ['2026-04', '2026-05']) await as('admin').post(`/api/payroll/${ids.equipier}/${month}/validate`);
    const { unread, items } = await inbox('equipier');
    expect(unread).toBe(2);
    expect(items[0]).toMatchObject({ read: false, day: now().day, data: { month: '2026-05' } });
    await as('leader').post('/api/notifications/read', { id: items[0]!.id });
    await as('leader').post('/api/notifications/read');
    expect((await inbox('equipier')).unread).toBe(2);
    expect((await as('equipier').post('/api/notifications/read', { id: items[0]!.id })).status).toBe(204);
    expect((await inbox('equipier')).items.map((n) => n.read)).toEqual([true, false]);
    expect((await as('equipier').post('/api/notifications/read')).status).toBe(204);
    expect((await inbox('equipier')).unread).toBe(0);
  });
});

describe('notes de frais', () => {
  const pdf = Buffer.from('%PDF-1.4 reçu');
  const spent = { category: 'transport', day: '2026-02-10', amount: 80.5, note: 'Taxi — client' };
  const send = (who: string, body: object, name = 'reçu.pdf', content = pdf) => request(app).post('/api/expenses')
    .set('Authorization', `Bearer ${tokens[who]}`).set('Content-Type', 'application/octet-stream')
    .set('X-Nom-Fichier', encodeURIComponent(name)).set('X-Depense', encodeURIComponent(JSON.stringify(body))).send(content);
  const act = (who: string, id: string, path: string, body: object = {}) => as(who).post(`/api/expenses/${id}/${path}`, body);
  const mine = async () => (await as('voyageur').get('/api/expenses')).body;
  const sheet = (month: string) => `/api/payroll/${ids.voyageur}/${month}`;
  const refunds = async (month: string) => ((await as('admin').get(sheet(month))).body.payslip.reimbursements as { amount: number }[]).map((r) => r.amount);
  const reopen = (month: string) => request(app).delete(`${sheet(month)}/validate`).set('Authorization', `Bearer ${tokens.admin}`);
  let id: string;

  it('exige un reçu et une dépense valides', async () => {
    await create('voyageur', { managerId: ids.chef, salary: 1500 });
    expect((await request(app).post('/api/expenses')).status).toBe(401);
    expect((await send('voyageur', spent, 'reçu.pdf', Buffer.from('<script>'))).status).toBe(400);
    expect((await send('voyageur', spent, 'reçu.docx', Buffer.from([0x50, 0x4b, 3, 4]))).status).toBe(400);
    expect((await send('voyageur', spent, 'gros.pdf', Buffer.concat([pdf, Buffer.alloc(2_100_000)]))).status).toBe(413);
    for (const wrong of [{ amount: 0 }, { category: 'loisirs' }, { day: '2999-01-01' }, { day: '' }]) {
      expect((await send('voyageur', { ...spent, ...wrong })).status).toBe(400);
    }
    expect((await send('voyageur', { ...spent, employeeId: ids.membre })).status).toBe(403);
    expect(await mine()).toEqual([]);
  });
  it('réserve la note à la personne et aux RH, et la décision aux RH', async () => {
    id = (await send('voyageur', spent)).body.id;
    expect(await mine()).toMatchObject([{ id, ...spent, receipt: 'reçu.pdf', status: 'en_attente', canDecide: false, paidMonth: null }]);
    for (const who of ['chef', 'voyageur']) {
      expect((await as(who).get('/api/expenses?scope=toutes')).status).toBe(403);
      expect((await act(who, id, 'decision', { decision: 'approuve' })).status).toBe(403);
      expect((await as(who).put(`/api/expenses/${id}/paid`, { paid: true })).status).toBe(403);
    }
    expect((await as('chef').get('/api/expenses')).body).toEqual([]);
    expect((await as('chef').get(`/api/expenses/${id}/receipt`)).status).toBe(404);
    expect((await act('chef', id, 'cancel')).status).toBe(404);
    for (const who of ['voyageur', 'admin']) {
      const file = await as(who).get(`/api/expenses/${id}/receipt`);
      expect(file.headers['content-disposition']).toContain('attachment');
      expect(Buffer.compare(file.body, pdf)).toBe(0);
    }
    const announced = (await as('admin').get('/api/notifications')).body.items.filter((n: { data: { about: string } }) => n.data.about === 'frais');
    expect(announced).toMatchObject([{ kind: 'demande', data: { type: 'transport', amount: 80.5, employee: 'Test voyageur' } }]);
  });
  it('rembourse une seule fois, sur la première fiche validée', async () => {
    expect(await refunds('2026-02')).toEqual([]);
    expect((await act('admin', id, 'decision', { decision: 'approuve' })).status).toBe(204);
    expect((await act('admin', id, 'decision', { decision: 'refuse' })).status).toBe(409);
    expect((await as('voyageur').get('/api/notifications')).body.items[0]).toMatchObject({ kind: 'decision', data: { about: 'frais', status: 'approuve' } });
    // Pas avant le mois de la dépense ; ensuite, la première fiche validée la prend.
    expect(await refunds('2026-01')).toEqual([]);
    expect(await refunds('2026-02')).toEqual([80.5]);
    expect((await as('admin').post(`${sheet('2026-03')}/validate`)).status).toBe(204);
    expect((await mine())[0].paidMonth).toBe('2026-03');
    expect(await refunds('2026-02')).toEqual([]);
    expect(await refunds('2026-03')).toEqual([80.5]);
    expect((await as('voyageur').get(`${sheet('2026-03')}/pdf`)).status).toBe(200);
    expect((await act('admin', id, 'cancel')).status).toBe(409);
    expect((await as('admin').put(`/api/expenses/${id}/paid`, { paid: true })).status).toBe(409);
  });
  it('ne compte pas les frais dans l’attestation de salaire', async () => {
    const asked = (await as('voyageur').post('/api/requests', { type: 'attestation_salaire' })).body.id;
    expect((await as('admin').post(`/api/requests/${asked}/decision`, { decision: 'approuve' })).status).toBe(204);
    const { salary } = (await pool.query('SELECT document FROM admin_requests WHERE id = $1', [asked])).rows[0].document;
    const [{ net }] = (await as('voyageur').get('/api/payroll/me')).body;
    expect(salary.payslips[0].net).toBeCloseTo(net - 80.5, 3);
  });
  it('redevient due si la validation est annulée, ou se règle hors paie', async () => {
    expect((await reopen('2026-03')).status).toBe(204);
    expect(await refunds('2026-03')).toEqual([80.5]);
    const pay = (paid: boolean) => as('admin').put(`/api/expenses/${id}/paid`, { paid });
    expect((await pay(true)).status).toBe(204);
    expect((await mine())[0]).toMatchObject({ paidOn: now().day, paidMonth: null });
    expect(await refunds('2026-03')).toEqual([]);
    expect((await act('admin', id, 'cancel')).status).toBe(409);
    expect((await pay(false)).status).toBe(204);
    expect(await refunds('2026-03')).toEqual([80.5]);
    expect((await act('voyageur', id, 'cancel')).status).toBe(409);
    expect((await act('admin', id, 'cancel')).status).toBe(204);
    expect(await refunds('2026-03')).toEqual([]);
  });
  it('ne rembourse pas deux fois quand deux mois sont validés en même temps', async () => {
    const twice = (await send('admin', { ...spent, employeeId: ids.voyageur })).body.id;
    await act('admin', twice, 'decision', { decision: 'approuve' });
    await Promise.all(['2026-04', '2026-05'].map((m) => as('admin').post(`${sheet(m)}/validate`)));
    expect([...await refunds('2026-04'), ...await refunds('2026-05')]).toEqual([80.5]);
  });
});

describe('évaluations', () => {
  const person1 = () => `/api/reviews/employee/${ids.evalue}`;
  const seen = async (who: string) => (await as(who).get(person1())).body;
  const open = (who: string, employeeId = ids.evalue) => as(who).post('/api/reviews', { employeeId, kind: 'annuel', day: '2026-12-10' });
  const announced = async (who: string) => (await as(who).get('/api/notifications')).body.items
    .filter((n: { kind: string }) => n.kind === 'evaluation').map((n: { data: { step: string } }) => n.data.step);
  const remove = (who: string, path: string) => request(app).delete(`/api/reviews/${path}`).set('Authorization', `Bearer ${tokens[who]}`);
  const draft = { day: '2026-12-10', strengths: 'Rigueur', improvements: 'Délais', summary: 'Bonne année', rating: 4 };
  let id: string;

  it('réserve l’ouverture au responsable et aux RH, jamais pour soi', async () => {
    // Nouvelle instance : la suite a déjà utilisé les connexions permises par quart d’heure.
    app = createApp(pool);
    await create('evaluateur', { role: 'manager' });
    await create('evalue', { managerId: ids.evaluateur });
    expect((await open('evalue')).status).toBe(403);
    expect((await open('chef')).status).toBe(404);
    for (const who of ['admin', 'evaluateur']) expect((await open(who, ids[who])).status).toBe(404);
    id = (await open('evaluateur')).body.id;
    expect((await open('admin')).status).toBe(409);
    expect(await announced('evalue')).toEqual(['ouverte']);
    expect((await as('evaluateur').get('/api/reviews/people')).body).toMatchObject([{ id: ids.evalue, status: 'preparation', rating: null }]);
    expect((await as('evalue').get('/api/reviews/people')).status).toBe(403);
    expect((await as('chef').get(person1())).status).toBe(404);
  });
  it('cache la partie de l’évaluateur jusqu’au partage', async () => {
    expect((await as('evalue').put(`/api/reviews/${id}/self`, { text: 'Mon bilan' })).status).toBe(204);
    expect((await as('evaluateur').put(`/api/reviews/${id}/self`, { text: 'x' })).status).toBe(409);
    for (const who of ['evalue', 'chef']) expect((await as(who).put(`/api/reviews/${id}`, draft)).status).toBeGreaterThanOrEqual(403);
    expect((await as('evaluateur').put(`/api/reviews/${id}`, draft)).status).toBe(204);
    expect((await seen('evalue')).reviews[0]).toMatchObject({ selfReview: 'Mon bilan', strengths: null, improvements: null, summary: null, rating: null });
    for (const who of ['evaluateur', 'admin']) expect((await seen(who)).reviews[0]).toMatchObject({ selfReview: 'Mon bilan', summary: 'Bonne année', rating: 4 });
    expect((await as('evalue').post(`/api/reviews/${id}/acknowledge`, {})).status).toBe(409);
  });
  it('fige au partage, se reprend, puis devient définitive', async () => {
    const share = (extra: object = {}) => as('evaluateur').put(`/api/reviews/${id}`, { ...draft, ...extra, share: true });
    expect((await share({ rating: 0 })).status).toBe(400);
    expect((await share({ summary: ' ' })).status).toBe(400);
    expect((await share()).status).toBe(204);
    expect(await announced('evalue')).toEqual(['partagee']);
    expect((await seen('evalue')).reviews[0]).toMatchObject({ summary: 'Bonne année', rating: 4 });
    expect((await as('evalue').put(`/api/reviews/${id}/self`, { text: 'trop tard' })).status).toBe(409);
    expect((await as('evaluateur').put(`/api/reviews/${id}`, draft)).status).toBe(409);
    expect((await remove('evaluateur', id)).status).toBe(409);
    expect((await as('evalue').post(`/api/reviews/${id}/reopen`)).status).toBe(403);
    expect((await as('evaluateur').post(`/api/reviews/${id}/reopen`)).status).toBe(204);
    expect((await seen('evalue')).reviews[0].summary).toBe(null);
    expect((await share()).status).toBe(204);
    expect((await as('evaluateur').post(`/api/reviews/${id}/acknowledge`, {})).status).toBe(409);
    expect((await as('evalue').post(`/api/reviews/${id}/acknowledge`, { comment: 'Merci' })).status).toBe(204);
    expect((await seen('evaluateur')).reviews[0]).toMatchObject({ status: 'terminee', employeeComment: 'Merci', completedOn: now().day });
    expect(await announced('evaluateur')).toEqual(['terminee']);
    expect(await announced('evalue')).toEqual([]);
    expect((await as('admin').post(`/api/reviews/${id}/reopen`)).status).toBe(409);
  });
  it('supprime une évaluation en préparation avec son annonce, et permet la suivante', async () => {
    const next = (await open('admin')).body.id;
    expect(await announced('evalue')).toEqual(['ouverte']);
    expect((await remove('chef', next)).status).toBe(404);
    expect((await remove('evaluateur', next)).status).toBe(204);
    expect(await announced('evalue')).toEqual([]);
    expect((await seen('evalue')).reviews).toHaveLength(1);
  });
  it('réserve les objectifs à l’évaluateur et les montre à la personne', async () => {
    const add = (who: string) => as(who).post(`/api/reviews/objectives/employee/${ids.evalue}`, { title: 'Former un collègue', dueOn: '2027-06-30' });
    expect((await add('evalue')).status).toBe(403);
    expect((await add('chef')).status).toBe(404);
    const goal = (await add('evaluateur')).body.id;
    expect((await seen('evalue')).objectives).toEqual([{ id: goal, title: 'Former un collègue', dueOn: '2027-06-30', status: 'en_cours' }]);
    expect((await as('chef').put(`/api/reviews/objectives/${goal}`, { status: 'atteint' })).status).toBe(404);
    expect((await as('evalue').put(`/api/reviews/objectives/${goal}`, { status: 'atteint' })).status).toBe(403);
    expect((await as('evaluateur').put(`/api/reviews/objectives/${goal}`, { status: 'fini' })).status).toBe(400);
    expect((await as('evaluateur').put(`/api/reviews/objectives/${goal}`, { status: 'atteint' })).status).toBe(204);
    expect((await seen('evalue')).objectives[0].status).toBe('atteint');
    expect((await remove('chef', `objectives/${goal}`)).status).toBe(404);
    expect((await remove('admin', `objectives/${goal}`)).status).toBe(204);
  });
});

describe('utilisateurs', () => {
  const user = (name: string, extra: object = {}) => ({
    firstName: 'Test', lastName: name, email: `${name}@test.fr`, role: 'employe', isActive: true, ...extra,
  });
  const access = (closed: object) => as('admin').put('/api/users/access', { manager: [], employe: [], ...closed });
  beforeAll(async () => {
    await create('gerant', { role: 'manager' });
    await create('compte', { managerId: ids.gerant });
  });

  it('réserve la gestion aux RH', async () => {
    for (const who of ['gerant', 'compte']) {
      expect((await as(who).get('/api/users')).status).toBe(403);
      expect((await as(who).get('/api/users/access')).status).toBe(403);
      expect((await as(who).put('/api/users/access', { manager: [], employe: [] })).status).toBe(403);
      expect((await as(who).put(`/api/users/${ids.compte}`, user('compte', { role: 'admin_rh' }))).status).toBe(403);
      expect((await as(who).post(`/api/employees/${ids.admin}/password`, { password: PASSWORD })).status).toBe(403);
    }
    const list = (await as('admin').get('/api/users')).body;
    expect(list.find((u: { id: string }) => u.id === ids.gerant)).toMatchObject({ role: 'manager', reports: 1 });
    expect(JSON.stringify(list)).not.toContain('hash');
  });

  it('modifie l’identité et le rôle sans toucher au reste de la fiche', async () => {
    const path = `/api/employees/${ids.compte}`;
    const before = (await as('admin').get(path)).body;
    expect((await as('admin').put(`/api/users/${ids.compte}`, user('compte', { firstName: 'Nouveau', role: 'manager' }))).status).toBe(204);
    expect((await as('admin').get(path)).body).toEqual({ ...before, firstName: 'Nouveau', role: 'manager' });
    expect((await as('compte').get('/api/dashboard')).status).toBe(200);
    expect((await as('admin').put(`/api/users/${ids.compte}`, user('gerant'))).status).toBe(409);
    await as('admin').put(`/api/users/${ids.compte}`, user('compte'));
    expect((await as('compte').get('/api/dashboard')).status).toBe(403);
    expect((await as('admin').put(`/api/users/${ids.admin}`, user('admin'))).status).toBe(400);
  });

  it('ferme une page à un rôle, dans l’API aussi, puis la rouvre', async () => {
    const leave = { type: 'conge_paye', startDate: '2027-06-07', endDate: '2027-06-08' };
    expect((await access({ manager: ['conges', 'employes', 'presences'], employe: ['paie'] })).status).toBe(204);
    expect((await as('admin').get('/api/users/access')).body.employe).toEqual(['paie']);
    for (const path of ['/api/payroll/me', '/api/loans', '/api/expenses', '/API/Loans']) {
      expect((await as('compte').get(path)).status).toBe(403);
      expect((await as('gerant').get(path)).status).toBe(200);
      expect((await as('admin').get(path)).status).toBe(200);
    }
    for (const path of ['/api/employees', '/api/leaves', '/api/attendance/me']) expect((await as('gerant').get(path)).status).toBe(403);
    expect((await as('gerant').get('/api/leaves/calendar?month=2027-06')).status).toBe(200);
    expect((await as('gerant').get(`/api/employees/${ids.gerant}`)).status).toBe(200);
    expect((await as('gerant').get('/api/dashboard')).body).toMatchObject({ trend: [], pendingLeaves: 0 });
    expect((await login('compte@test.fr')).body.user.closedPages).toEqual(['paie']);
    // Le responsable ne peut plus valider : la demande va aux RH.
    const { id } = (await as('compte').post('/api/leaves', leave)).body;
    const told = await pool.query('SELECT employee_id FROM notifications WHERE source = $1', [`conge:${id}`]);
    expect(told.rows.map((r) => r.employee_id)).toContain(ids.admin);
    expect(told.rows.map((r) => r.employee_id)).not.toContain(ids.gerant);
    await as('admin').post(`/api/leaves/${id}/decision`, { decision: 'refuse', comment: 'Non' });
    const seen = async () => (await as('compte').get('/api/notifications')).body;
    expect((await seen()).unread).toBe(1);
    await access({ employe: ['conges'] });
    expect(await seen()).toEqual({ unread: 0, items: [] });
    expect((await as('compte').get('/api/loans')).status).toBe(200);
    await access({});
    expect((await seen()).unread).toBe(1);
    expect((await access({ employe: ['planning'] })).status).toBe(400);
    expect((await as('admin').put('/api/users/access', { manager: [], employe: [], admin_rh: ['paie'] })).status).toBe(204);
    expect((await as('admin').get('/api/payroll/me')).status).toBe(200);
  });

  it('accepte un mot de passe saisi, provisoire, et ferme les sessions', async () => {
    const path = `/api/employees/${ids.compte}/password`;
    expect((await as('admin').post(path, { password: 'court' })).status).toBe(400);
    const chosen = 'choisi-par-les-rh';
    expect((await as('admin').post(path, { password: chosen })).body.temporaryPassword).toBe(chosen);
    expect((await as('compte').get('/api/leaves')).status).toBe(401);
    expect((await login('compte@test.fr')).status).toBe(401);
    expect((await login('compte@test.fr', chosen)).body.user.mustChangePassword).toBe(true);
    expect((await as('admin').post(path, {})).body.temporaryPassword).toHaveLength(12);
    expect((await as('admin').post(`/api/employees/${ids.admin}/password`, { password: chosen })).status).toBe(400);
  });

  it('désactive un compte et retire son équipe à un ancien manager', async () => {
    await as('admin').put(`/api/users/${ids.gerant}`, user('gerant'));
    expect((await as('admin').get(`/api/employees/${ids.compte}`)).body.managerId).toBeNull();
    await as('admin').put(`/api/users/${ids.gerant}`, user('gerant', { isActive: false }));
    expect((await login('gerant@test.fr')).status).toBe(403);
  });
});

describe('historique des actions', () => {
  const history = async (query = '') => (await as('admin').get(`/api/users/history${query}`)).body;
  const last = async () => (await history()).items[0];
  beforeAll(() => create('suivi'));

  it('se réserve aux RH', async () => {
    expect((await as('suivi').get('/api/users/history')).status).toBe(403);
    expect((await as('chef').get('/api/users/history')).status).toBe(403);
  });

  it('note la création, puis le mot de passe choisi par la personne', async () => {
    const [own, created] = (await history()).items;
    expect(own).toMatchObject({ action: 'mot_de_passe', actorId: ids.suivi, targetId: ids.suivi, day: now().day });
    expect(created).toMatchObject({ action: 'creation', actor: 'Ada Admin', targetId: ids.suivi, data: { role: 'employe' } });
  });

  it('garde l’avant et l’après du compte, mais seulement le nom des champs privés', async () => {
    const user = { firstName: 'Test', lastName: 'suivi', email: 'suivi@test.fr', role: 'manager', isActive: true };
    await as('admin').put(`/api/users/${ids.suivi}`, user);
    const changed = await last();
    expect(changed).toMatchObject({ action: 'modification', actorId: ids.admin, data: { changes: { role: ['employe', 'manager'] } } });
    await as('admin').put(`/api/users/${ids.suivi}`, user);
    expect((await last()).id).toBe(changed.id);
    await as('admin').put(`/api/employees/${ids.suivi}`, person('suivi@test.fr', { role: 'manager', salary: 4321, nationalId: '09876543' }));
    expect((await last()).data).toEqual({ changes: { salary: null, personal: null } });
  });

  it('n’enregistre ni action refusée ni mot de passe', async () => {
    const before = (await last()).id;
    const refused = await as('admin').put(`/api/users/${ids.suivi}`,
      { firstName: 'Test', lastName: 'suivi', email: 'admin@test.fr', role: 'manager', isActive: true });
    expect(refused.status).toBe(409);
    expect((await last()).id).toBe(before);
    await as('admin').post(`/api/employees/${ids.suivi}/password`, { password: 'secret-a-ne-pas-noter' });
    expect(await last()).toMatchObject({ action: 'mot_de_passe', actorId: ids.admin, targetId: ids.suivi, data: {} });
  });

  it('note les pages fermées et rouvertes', async () => {
    await as('admin').put('/api/users/access', { manager: ['paie'], employe: [] });
    expect(await last()).toMatchObject({ action: 'acces', target: null, data: { opened: [], closed: ['manager:paie'] } });
    await as('admin').put('/api/users/access', { manager: [], employe: ['paie'] });
    expect((await last()).data).toEqual({ opened: ['manager:paie'], closed: ['employe:paie'] });
    await as('admin').put('/api/users/access', { manager: [], employe: [] });
  });

  it('filtre et donne la suite', async () => {
    const { items } = await history('?action=acces');
    expect(new Set(items.map((i: { action: string }) => i.action))).toEqual(new Set(['acces']));
    const next = await history(`?action=acces&before=${items[0].id}`);
    expect(next.items[0].id).toBe(items[1].id);
    await pool.query("INSERT INTO action_log (action) SELECT 'acces' FROM generate_series(1, 51)");
    const page = await history();
    expect(page.items).toHaveLength(50);
    expect(page.more).toBe(true);
  });
});

describe('exports Excel', () => {
  const PATHS = ['/api/employees/export', '/api/leaves/export?year=2027', '/api/attendance/export?month=2026-01', '/api/payroll/export?month=2026-01'];
  const BALANCES = '/api/leaves/balances?year=2027';
  /** Texte brut des feuilles : cellules et chaînes partagées. */
  const read = async (who: string, path: string) => {
    const res = await as(who).get(path).buffer(true).parse((r, done) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => done(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('spreadsheetml');
    const files = unzipSync(new Uint8Array(res.body as Buffer));
    return Object.entries(files).filter(([name]) => /sharedStrings|worksheets\/sheet/.test(name)).map(([, data]) => strFromU8(data)).join('');
  };
  beforeAll(async () => {
    await create('chefexport', { role: 'manager', salary: 7777 });
    await create('exporte', { managerId: ids.chefexport, salary: 1234.5, nationalId: 'CIN-SECRET', phone: '=1+1' });
    await pool.query("INSERT INTO attendance (employee_id, day, status, check_in, note) VALUES ($1, '2026-01-05', 'retard', '09:40', 'Bus <en> retard\u0001 & pluie')", [ids.exporte]);
    await pool.query("INSERT INTO attendance (employee_id, day, status) VALUES ($1, '2026-01-06', 'present')", [ids.admin]);
  });

  it('refuse les employés, et la paie aux managers', async () => {
    for (const path of PATHS) expect((await as('exporte').get(path)).status).toBe(403);
    expect((await as('chefexport').get(PATHS[3]!)).status).toBe(403);
    expect((await as('admin').get('/api/leaves/export?year=abc')).status).toBe(400);
    expect((await as('admin').get('/api/attendance/export')).status).toBe(400);
  });

  it('limite le manager à son équipe, sans données privées', async () => {
    const mine = await read('chefexport', PATHS[0]!);
    expect(mine).toContain('exporte@test.fr');
    expect(mine).not.toContain('admin@test.fr');
    for (const secret of ['CIN-SECRET', '1234.5', '7777', 'Salaire']) expect(mine).not.toContain(secret);
    const all = await read('admin', PATHS[0]!);
    for (const value of ['admin@test.fr', 'CIN-SECRET', '1234.5']) expect(all).toContain(value);
    expect(all).not.toContain('<f>');
    const days = await read('chefexport', PATHS[2]!);
    expect(days).toContain('Bus &lt;en&gt; retard &amp; pluie');
    expect(days).not.toContain('Ada Admin');
  });

  it('suit les filtres et les accès par rôle', async () => {
    const found = await read('admin', '/api/employees/export?search=exporte%40test');
    expect(found).toContain('exporte@test.fr');
    expect(found).not.toContain('admin@test.fr');
    expect(await read('admin', '/api/employees/export?search=personne-de-ce-nom')).toContain('Matricule');
    await as('admin').put('/api/users/access', { manager: ['employes', 'conges', 'presences'], employe: [] });
    for (const path of PATHS.slice(0, 3)) expect((await as('chefexport').get(path)).status).toBe(403);
    await as('admin').put('/api/users/access', { manager: [], employe: [] });
  });

  it('donne les soldes de l’équipe, pas ceux des autres', async () => {
    const ask = async (type: string, day: string) =>
      (await as('exporte').post('/api/leaves', { type, startDate: day, endDate: day })).body.id as string;
    const approved = await ask('conge_paye', '2027-08-02');
    await as('chefexport').post(`/api/leaves/${approved}/decision`, { decision: 'approuve' });
    const refused = await ask('conge_paye', '2027-08-03');
    await as('chefexport').post(`/api/leaves/${refused}/decision`, { decision: 'refuse' });
    await ask('conge_paye', '2027-08-04');
    await ask('maladie', '2027-08-05');
    expect((await as('exporte').get(BALANCES)).status).toBe(403);
    expect((await as('exporte').get('/api/leaves/balances/export?year=2027')).status).toBe(403);
    expect((await as('admin').get('/api/leaves/balances')).status).toBe(400);
    const team = (await as('chefexport').get(BALANCES)).body as { employeeId: string }[];
    expect(team.map((b) => b.employeeId).sort()).toEqual([ids.chefexport, ids.exporte].sort());
    expect(team.find((b) => b.employeeId === ids.exporte)).toMatchObject({ allowance: 10, taken: 1, pending: 1, remaining: 8 });
    const all = (await as('admin').get(BALANCES)).body as { employeeId: string }[];
    expect(all.map((b) => b.employeeId)).toEqual(expect.arrayContaining([ids.admin, ids.exporte]));
    // Une autre année repart du droit entier ; avant l'embauche, la personne n'apparaît pas.
    const next = (await as('chefexport').get('/api/leaves/balances?year=2028')).body as { employeeId: string }[];
    expect(next.find((b) => b.employeeId === ids.exporte)).toMatchObject({ taken: 0, pending: 0, remaining: 10 });
    expect((await as('chefexport').get('/api/leaves/balances?year=2024')).body).toEqual([]);
    const file = await read('chefexport', '/api/leaves/balances/export?year=2027');
    expect(file).toContain('Restant');
    expect(file).toContain('exporte');
    expect(file).not.toContain('Ada Admin');
  });

  it('exporte les congés de l’année et la paie avec son total', async () => {
    const leave = await as('exporte').post('/api/leaves', { type: 'conge_paye', startDate: '2027-07-05', endDate: '2027-07-06', reason: 'Voyage' });
    expect(leave.status).toBe(201);
    expect(await read('chefexport', PATHS[1]!)).toContain('Voyage');
    expect(await read('chefexport', '/api/leaves/export?year=2026')).not.toContain('Voyage');
    const pay = await read('admin', PATHS[3]!);
    for (const value of ['Net à payer', 'Brouillon', 'Total', '1234.5']) expect(pay).toContain(value);
  });
});

describe('solde de tout compte', () => {
  const month = '2026-06';
  const del = (who: string, path: string) => request(app).delete(path).set('Authorization', `Bearer ${tokens[who]}`);
  const url = () => `/api/payroll/settlement/${ids.partant}`;
  const depart = (date: string, reason = 'licenciement') => as('admin').put(`/api/contracts/employee/${ids.partant}/departure`, { date, reason });
  const slip = async () => (await as('admin').get(`/api/payroll/${ids.partant}/${month}`)).body.payslip;
  const body = { leaveDays: 5, noticeMonths: 1, severance: 1700, severanceTaxable: false };
  let loan: string;
  beforeAll(async () => {
    await create('partant', { hireDate: '2025-01-01', salary: 2200, annualLeaveDays: 24 });
    loan = (await as('partant').post('/api/loans', { kind: 'pret', amount: 900 })).body.id;
    const agreed = await as('admin').post(`/api/loans/${loan}/decision`, { decision: 'approuve', installment: 100, firstMonth: now().day.slice(0, 7) });
    expect(agreed.status).toBe(204);
  });

  it('exige un départ et se réserve aux RH', async () => {
    expect((await as('admin').get(url())).status).toBe(404);
    expect((await as('admin').put(url(), body)).status).toBe(404);
    expect((await depart('2026-06-30')).status).toBe(204);
    for (const who of ['chef', 'partant']) {
      expect((await as(who).get(url())).status).toBe(403);
      expect((await as(who).put(url(), body)).status).toBe(403);
      expect((await del(who, url())).status).toBe(403);
    }
    expect((await as('admin').get(url())).body).toMatchObject({ reason: 'licenciement', saved: null, proposal: { months: 18, severance: 1800 } });
    expect((await as('admin').put(url(), { ...body, leaveDays: -1 })).status).toBe(400);
  });

  it('s’ajoute à la dernière fiche et solde les prêts', async () => {
    const before = await slip();
    expect(before.repayments).toEqual([]);
    expect((await as('admin').put(url(), body)).status).toBe(204);
    const after = await slip();
    expect(after.gross).toBeCloseTo(before.gross + 500 + 2200, 3);
    expect(after.nonTaxable).toEqual([{ label: 'Indemnité de licenciement', amount: 1700 }]);
    expect(after.repayments).toEqual([{ loanId: loan, amount: 900 }]);
    expect((await as('admin').get(url())).body.saved).toMatchObject(body);
  });

  it('retient le préavis d’un démissionnaire et repart de zéro si le départ change', async () => {
    expect((await depart('2026-06-30', 'demission')).status).toBe(204);
    expect((await as('admin').get(url())).body.saved).toBeNull();
    await as('admin').put(url(), { ...body, severance: 0 });
    expect((await slip()).deductions[0]).toMatchObject({ label: 'Préavis non effectué', amount: 2200 });
    // Même départ enregistré de nouveau : rien ne se perd.
    await depart('2026-06-30', 'demission');
    expect((await as('admin').get(url())).body.saved).not.toBeNull();
    await depart('2026-06-30');
    await as('admin').put(url(), body);
  });

  it('se fige à la validation et donne un reçu à la personne et aux RH', async () => {
    const pdf = (who: string) => as(who).get(`${url()}/pdf`);
    const validate = `/api/payroll/${ids.partant}/${month}/validate`;
    expect((await pdf('admin')).status).toBe(404);
    expect((await as('admin').post(validate)).status).toBe(204);
    for (const who of ['admin', 'partant']) {
      const res = await pdf(who);
      expect(res.headers['content-type']).toBe('application/pdf');
      expect(res.body.subarray(0, 5).toString()).toBe('%PDF-');
    }
    expect((await pdf('chef')).status).toBe(404);
    expect((await as('partant').get('/api/payroll/me')).body).toMatchObject([{ month, settlement: true }]);
    expect((await as('admin').put(url(), body)).status).toBe(409);
    expect((await del('admin', url())).status).toBe(409);
    expect((await depart('2026-06-29')).status).toBe(409);
    expect((await as('admin').get('/api/loans?scope=toutes')).body.find((l: { id: string }) => l.id === loan).remaining).toBe(0);
    expect((await del('admin', validate)).status).toBe(204);
    expect((await as('admin').get('/api/loans?scope=toutes')).body.find((l: { id: string }) => l.id === loan).remaining).toBe(900);
    expect((await del('admin', url())).status).toBe(204);
    expect((await slip()).nonTaxable).toEqual([]);
  });
});

describe('désactivation', () => {
  it('coupe l’accès', async () => {
    await as('admin').put(`/api/employees/${ids.autre}`, person('autre@test.fr', { isActive: false }));
    expect((await as('autre').get('/api/leaves')).status).toBe(403);
  });
});

describe('heures supplémentaires', () => {
  const slip = async () => (await as('admin').get(`/api/payroll/${ids.membre}/2026-03`)).body.payslip;
  const setApproval = async (overtimeApproval: boolean) => {
    const settings = (await as('admin').get('/api/payroll/settings')).body;
    expect((await as('admin').put('/api/payroll/settings', { ...settings, overtimeApproval })).status).toBe(204);
  };

  it('suit la demande jusqu’à la paie, validée par le responsable', async () => {
    const declared = await as('membre').post('/api/overtime', { day: '2026-03-10', minutes: 90, reason: 'Livraison' });
    expect(declared.status).toBe(201);
    expect((await as('membre').post('/api/overtime', { day: '2026-03-10', minutes: 30 })).status).toBe(409);
    expect((await as('membre').post('/api/overtime', { day: '2099-01-01', minutes: 30 })).status).toBe(400);
    expect((await as('membre').get('/api/overtime?scope=equipe&month=2026-03')).status).toBe(403);
    expect((await as('gerant').post(`/api/overtime/${declared.body.id}/decision`, { decision: 'approuve' })).status).toBe(403);
    expect((await as('membre').post(`/api/overtime/${declared.body.id}/decision`, { decision: 'approuve' })).status).toBe(403);

    const notified = (await as('chef').get('/api/notifications')).body;
    expect(JSON.stringify(notified)).toContain('"about":"heures"');
    const team = (await as('chef').get('/api/overtime?scope=equipe&month=2026-03')).body;
    expect(team.items).toMatchObject([{ id: declared.body.id, minutes: 90, status: 'en_attente', canDecide: true }]);

    await setApproval(true);
    expect((await slip()).counts.overtimeHours).toBe(0);
    expect((await as('chef').post(`/api/overtime/${declared.body.id}/decision`, { decision: 'approuve' })).status).toBe(204);
    expect((await as('chef').post(`/api/overtime/${declared.body.id}/decision`, { decision: 'refuse' })).status).toBe(409);
    expect((await slip()).counts.overtimeHours).toBe(1.5);
    const mine = (await as('membre').get('/api/overtime?month=2026-03')).body;
    expect(mine).toMatchObject({ approval: true, items: [{ status: 'approuve', canCancel: false }] });

    expect((await as('chef').post(`/api/overtime/${declared.body.id}/cancel`, {})).status).toBe(204);
    expect((await slip()).counts.overtimeHours).toBe(0);
    await setApproval(false);
  });

  it('accepte d’office les heures saisies par le responsable, sauf sur une fiche validée', async () => {
    const entered = await as('chef').post('/api/overtime', { employeeId: ids.membre, day: '2026-03-11', minutes: 60 });
    expect(entered.status).toBe(201);
    const items = (await as('membre').get('/api/overtime?month=2026-03')).body.items;
    expect(items.find((o: { id: string }) => o.id === entered.body.id)).toMatchObject({ status: 'approuve' });
    expect((await as('chef').post('/api/overtime', { employeeId: ids.autre, day: '2026-03-11', minutes: 60 })).status).toBe(403);
    expect((await as('membre').post('/api/overtime', { day: '2026-06-10', minutes: 60 })).status).toBe(409);
  });

  it('relève les dépassements des présences sans demande', async () => {
    await pool.query(
      `INSERT INTO attendance (employee_id, day, status, check_in, check_out) VALUES ($1, '2026-03-12', 'present', '08:00', '19:00')
       ON CONFLICT (employee_id, day) DO UPDATE SET status = 'present', check_in = '08:00', check_out = '19:00'`, [ids.membre],
    );
    const detected = (await as('chef').get('/api/overtime/detected?month=2026-03')).body;
    expect(detected).toContainEqual({ employeeId: ids.membre, employee: 'Test membre', day: '2026-03-12', kind: 'semaine', minutes: 120 });
    expect((await as('membre').get('/api/overtime/detected?month=2026-03')).status).toBe(403);
  });
});

describe('déclaration CNSS', () => {
  it('reprend les fiches validées du trimestre et signale celles à valider', async () => {
    for (const who of ['chef', 'membre']) expect((await as(who).get('/api/payroll/cnss?quarter=2026-T1')).status).toBe(403);
    expect((await as('admin').get('/api/payroll/cnss?quarter=2026-T5')).status).toBe(400);
    expect((await as('admin').post(`/api/payroll/${ids.membre}/2026-01/validate`)).status).toBe(204);
    const slip = (await as('admin').get(`/api/payroll/${ids.membre}/2026-01`)).body.payslip;

    const d = (await as('admin').get('/api/payroll/cnss?quarter=2026-T1')).body;
    expect(d.months).toEqual(['2026-01', '2026-02', '2026-03']);
    // D'autres fiches du trimestre ont pu être validées plus haut : seule celle-ci est vérifiée en détail.
    expect(d.lines).toContainEqual(expect.objectContaining({ employeeId: ids.membre, months: [slip.gross, null, null], total: slip.gross }));
    const sum = (values: number[]) => Math.round(values.reduce((a, b) => a + b, 0) * 1000) / 1000;
    expect(d.totals.salaries).toBe(sum(d.lines.map((l: { total: number }) => l.total)));
    expect(d.contributions.find((c: { label: string }) => c.label === 'CNSS').employee).toBeGreaterThanOrEqual(slip.contributions[0].amount);
    expect(d.pending).toContainEqual({ employeeId: ids.membre, name: 'Test membre', month: '2026-02' });

    const excel = await as('admin').get('/api/payroll/cnss/export?quarter=2026-T1');
    expect(excel.status).toBe(200);
    expect(excel.headers['content-type']).toContain('spreadsheetml');
    const pdf = await as('admin').get('/api/payroll/cnss/pdf?quarter=2026-T1');
    expect(pdf.status).toBe(200);
    expect(pdf.body.subarray(0, 5).toString()).toBe('%PDF-');
    const undo = await request(app).delete(`/api/payroll/${ids.membre}/2026-01/validate`).set('Authorization', `Bearer ${tokens.admin}`);
    expect(undo.status).toBe(204);
  });
});

/** Fiche sans connexion : le nombre de connexions par minute est limité. */
async function add(name: string, extra: object) {
  const created = await as('admin').post('/api/employees', person(`${name}@test.fr`, extra));
  expect(created.status).toBe(201);
  ids[name] = created.body.id;
}

describe('contrat à signer', () => {
  const base: ContractDocument = {
    company: { name: 'Société', address: 'Tunis', taxId: '', socialId: '' }, currency: 'DT',
    employee: { name: 'Test Signe', birthDate: null, nationalId: null, address: null, socialSecurity: null },
    type: 'cdi', startDate: '2026-01-01', endDate: null, trialEnd: null, reason: null, reasonDetail: null,
    jobTitle: 'Comptable', salary: 1500, workplace: null, weeklyHours: 40, clauses: null, annualLeaveDays: 24,
  };
  const text = (d: Partial<ContractDocument>) => articles({ ...base, ...d }).map((a) => `${a.title} ${a.text}`).join('\n');

  it('applique les règles de la loi 2025-9, pas aux contrats antérieurs', () => {
    const check = (d: Partial<ContractDocument>) => () => checkDocument({ ...base, ...d });
    const cdd = { type: 'cdd', endDate: '2026-12-31', reason: 'remplacement' } as const;
    expect(check(cdd)).not.toThrow();
    expect(check({ ...cdd, reason: null })).toThrow('motif');
    expect(check({ ...cdd, trialEnd: '2026-02-01' })).toThrow('essai');
    expect(check({ trialEnd: '2026-06-30' })).not.toThrow();
    expect(check({ trialEnd: '2026-07-01' })).toThrow('six mois');
    expect(check({ ...cdd, startDate: '2025-01-01', reason: null, trialEnd: '2025-02-01' })).not.toThrow();
  });

  it('adapte les articles au type', () => {
    expect(text({ trialEnd: '2026-03-31' })).toContain('31/03/2026');
    expect(text({})).not.toContain('Période d’essai');
    expect(text({ type: 'cdd', endDate: '2026-12-31', reason: 'remplacement', reasonDetail: 'Mme X' })).toContain('Mme X');
    for (const type of ['stage', 'freelance'] as const) expect(text({ type, endDate: '2026-12-31' })).not.toContain('CNSS');
  });

  it('se télécharge par les RH seulement, une fois le motif donné', async () => {
    await add('signe', { contract: 'cdd', hireDate: '2026-01-01', contractEnd: '2027-12-31', salary: 1500 });
    const list = async () => (await as('admin').get(`/api/contracts/employee/${ids.signe}`)).body.contracts;
    const [{ id }] = await list();
    const refused = await as('admin').get(`/api/contracts/${id}/pdf`);
    expect([refused.status, refused.body.message]).toEqual([400, 'Indiquez d’abord le motif du CDD : la loi l’exige.']);
    const body = {
      type: 'cdd', startDate: '2026-01-01', endDate: '2027-12-31', reason: 'surcroit', reasonDetail: 'Commande export',
      salary: '1650.5', weeklyHours: '', workplace: 'Sfax', clauses: 'x '.repeat(1400),
    };
    expect((await as('admin').put(`/api/contracts/${id}`, { ...body, weeklyHours: 60 })).status).toBe(400);
    expect((await as('admin').put(`/api/contracts/${id}`, body)).status).toBe(204);
    expect(await list()).toMatchObject([{ reason: 'surcroit', salary: 1650.5, weeklyHours: null, workplace: 'Sfax' }]);
    const pdf = await as('admin').get(`/api/contracts/${id}/pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.body.subarray(0, 5).toString()).toBe('%PDF-');
    for (const who of ['membre', 'chef']) expect((await as(who).get(`/api/contracts/${id}/pdf`)).status).toBe(403);
    // Le motif disparaît avec le type qui l'exige.
    expect((await as('admin').put(`/api/contracts/${id}`, { ...body, type: 'cdi' })).status).toBe(204);
    expect(await list()).toMatchObject([{ type: 'cdi', reason: null, reasonDetail: null }]);
  });
});

describe('paie groupée', () => {
  const period = '2025-11';
  const rows = async () => (await as('admin').get(`/api/payroll?month=${period}`)).body as { employeeId: string; validated: boolean; ready: boolean }[];

  it('valide les fiches prêtes, puis donne les bulletins et le dossier comptable', async () => {
    await add('groupe', { hireDate: '2025-01-01', salary: 1800 });
    await add('sanssalaire', { hireDate: '2025-01-01' });
    await add('quitte', { hireDate: '2025-01-01', salary: 1800 });
    expect((await as('admin').put(`/api/contracts/employee/${ids.quitte}/departure`, { date: '2025-11-20', reason: 'demission' })).status).toBe(204);
    for (const path of ['bulletins', 'comptable']) {
      expect((await as('admin').get(`/api/payroll/${path}?month=${period}`)).status).toBe(404);
      expect((await as('chef').get(`/api/payroll/${path}?month=${period}`)).status).toBe(403);
    }
    expect((await as('chef').post('/api/payroll/validate', { month: period })).status).toBe(403);
    expect((await as('admin').post('/api/payroll/validate', { month: '2999-01' })).status).toBe(400);

    const expected = (await rows()).filter((r) => r.ready).length;
    expect((await as('admin').post('/api/payroll/validate', { month: period })).body).toEqual({ validated: expected });
    const after = await rows();
    const of = (name: string) => after.find((r) => r.employeeId === ids[name]);
    expect(of('groupe')).toMatchObject({ validated: true, ready: false });
    expect(of('sanssalaire')).toMatchObject({ validated: false, ready: false });
    expect(of('quitte')).toMatchObject({ validated: false, ready: false });
    expect((await as('admin').post('/api/payroll/validate', { month: period })).body).toEqual({ validated: 0 });

    const pdf = await as('admin').get(`/api/payroll/bulletins?month=${period}`);
    expect(pdf.status).toBe(200);
    expect(pdf.body.toString('latin1').match(/\/Type \/Page\b/g)).toHaveLength(expected);
    const excel = await as('admin').get(`/api/payroll/comptable?month=${period}`);
    expect(excel.status).toBe(200);
    expect(excel.headers['content-type']).toContain('spreadsheetml');
  });
});

describe('modèles de contrat', () => {
  const load = async () => (await as('admin').get('/api/contracts/settings')).body;
  const save = (settings: object) => as('admin').put('/api/contracts/settings', settings);

  it('se réserve aux RH et part des modèles d’origine', async () => {
    for (const path of ['settings', 'settings/cdi/pdf']) expect((await as('chef').get(`/api/contracts/${path}`)).status).toBe(403);
    const { settings, defaults } = await load();
    expect((await as('chef').put('/api/contracts/settings', settings)).status).toBe(403);
    expect(settings.templates).toEqual({ cdi: null, cdd: null, stage: null, freelance: null });
    // Chaque modèle d'origine passe les contrôles appliqués aux modèles modifiés.
    expect((await save({ ...settings, templates: defaults })).status).toBe(204);
    expect((await save({ ...settings, signatory: 'Mme Test' })).status).toBe(204);
    expect((await load()).settings).toMatchObject({ signatory: 'Mme Test', templates: { cdi: null } });
    for (const type of ['cdi', 'cdd', 'stage', 'freelance']) {
      expect((await as('admin').get(`/api/contracts/settings/${type}/pdf`)).status).toBe(200);
    }
  });

  it('refuse un mot inconnu, l’arabe et un CDD sans motif', async () => {
    const { settings } = await load();
    const attempt = (type: string, text: string) => save({
      ...settings, templates: { ...settings.templates, [type]: { title: 'T', articles: [{ title: 'A', text }] } },
    });
    for (const text of ['{salair}', '{poste', 'poste}', 'عقد', '']) expect((await attempt('cdi', text)).status).toBe(400);
    expect((await attempt('cdd', 'Du travail {periode}')).status).toBe(400);
    expect((await attempt('cdd', '{motif} {periode}')).status).toBe(204);
    expect((await attempt('cdi', 'Bienvenue {nom}')).status).toBe(204);
    expect((await load()).settings.templates.cdi.articles).toEqual([{ title: 'A', text: 'Bienvenue {nom}' }]);
    expect((await save({ ...settings, signatory: '' })).status).toBe(204);
  });

  it('n’oublie ni l’essai ni les clauses absents du modèle', () => {
    const d: ContractDocument = {
      company: { name: 'Société', address: '', taxId: '', socialId: '' }, currency: 'DT', type: 'cdi', startDate: '2026-01-01',
      employee: { name: 'Test $& Nom', birthDate: null, nationalId: null, address: null, socialSecurity: null },
      endDate: null, trialEnd: '2026-03-31', reason: null, reasonDetail: null, jobTitle: null, salary: null, workplace: null,
      weeklyHours: null, clauses: 'Voiture', annualLeaveDays: 24,
    };
    const template = { title: 'T', articles: [{ title: 'A', text: '{nom} : {poste}, {salaire}' }] };
    expect(articles(d, template).map((a) => a.title)).toEqual(['A', 'Période d’essai', 'Clauses particulières']);
    expect(articles(d, template)[0]!.text).toMatch(/^Test \$& Nom : \.+, \.+ DT$/);
    expect(articles({ ...d, trialEnd: null, clauses: null }, template)).toHaveLength(1);
  });
});
