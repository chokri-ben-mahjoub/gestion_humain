import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import dgram from 'node:dgram';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import bcrypt from 'bcryptjs';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import writeExcelFile from 'write-excel-file/node';
import { createApp } from '../src/app.js';
import { now } from '../src/clock.js';
import { config } from '../src/config.js';
import { migrate } from '../src/db/migrate.js';
import { createPool } from '../src/db/pool.js';
import { computePayslip } from '../src/payroll/compute.js';
import { DEFAULT_SETTINGS } from '../src/payroll/settings.js';
import { addDays, computeDay, cut, dayStart, weekday, type Rules, type Shift } from '../src/timeclock/compute.js';
import { guessMapping, readTable, toPunches } from '../src/timeclock/files.js';
import { decodeTime, readDevice } from '../src/timeclock/zk.js';

const office: Shift = { id: 'j', name: 'Journée', start: '09:00', end: '18:00', breakMinutes: 60, lateMinutes: 15, days: [1, 2, 3, 4, 5], isDefault: true };
const night: Shift = { ...office, id: 'n', name: 'Nuit', start: '22:00', end: '06:00', breakMinutes: 0 };
const rules: Rules = { pairing: 'premier_dernier', duplicateMinutes: 3, countEarly: false };
/** « 09:00 » le jour même, « +06:00 » le lendemain. */
const at = (day: string, time: string) => dayStart(day) + (time.startsWith('+') ? 1440 : 0)
  + Number(time.slice(-5, -3)) * 60 + Number(time.slice(-2));

describe('calcul d’une journée', () => {
  const day = '2026-03-02';
  const compute = (shift: Shift, times: string[], extra: object = {}, r: Partial<Rules> = {}) => computeDay({
    day, shift, punches: times.map((x) => at(day, x)), now: at('2026-03-05', '12:00'), cut: cut(shift, day, shift), expected: true, canBeAbsent: true, ...extra,
  }, { ...rules, ...r });

  it('compte les heures, la pause, le retard et le départ anticipé', () => {
    expect(compute(office, ['08:50', '18:00'])).toMatchObject({ status: 'present', checkIn: '08:50', checkOut: '18:00', worked: 480, late: 0, early: 0 });
    expect(compute(office, ['09:15', '18:00'])).toMatchObject({ status: 'present', late: 0 });
    expect(compute(office, ['09:16', '17:00'])).toMatchObject({ status: 'retard', late: 16, early: 60, worked: 404 });
    expect(compute(office, ['08:00', '18:00'], {}, { countEarly: true })).toMatchObject({ worked: 540 });
  });
  it('suit une équipe de nuit jusqu’au lendemain', () => {
    expect(compute(night, ['21:55', '+06:02'])).toMatchObject({ status: 'present', checkIn: '21:55', checkOut: '06:02', worked: 482 });
    expect(compute(night, ['22:40', '+06:00'])).toMatchObject({ status: 'retard', late: 40, worked: 440 });
    // Arrivée après minuit : en retard de plus de deux heures.
    expect(compute(night, ['+00:10', '+06:00'])).toMatchObject({ status: 'retard', checkIn: '00:10', late: 130 });
  });
  it('ignore les doubles pointages et compte les pauses pointées', () => {
    expect(compute(office, ['09:00', '09:01', '18:00', '18:02'])).toMatchObject({ checkIn: '09:00', checkOut: '18:00', worked: 480 });
    expect(compute(office, ['09:00', '12:00', '13:30', '18:00'], {}, { pairing: 'paires' })).toMatchObject({ worked: 450, incomplete: false });
    expect(compute(office, ['09:00', '12:00', '18:00'], {}, { pairing: 'paires' })).toMatchObject({ worked: 480, incomplete: true });
  });
  it('signale un pointage manquant sans inventer d’heure', () => {
    expect(compute(office, ['09:00'])).toMatchObject({ checkIn: '09:00', checkOut: null, worked: null, incomplete: true });
    expect(compute(office, ['18:04'])).toMatchObject({ status: 'present', checkIn: null, checkOut: '18:04', incomplete: true });
    // En cours de journée, l'arrivée seule est normale.
    expect(compute(office, ['09:00'], { now: at(day, '11:00') })).toMatchObject({ incomplete: false });
  });
  it('ne déduit une absence que d’une journée attendue et terminée', () => {
    expect(compute(office, [])).toMatchObject({ status: 'absent' });
    expect(compute(office, [], { now: at(day, '17:00') })).toBeNull();
    expect(compute(night, [], { now: at(day, '+05:00') })).toBeNull();
    expect(compute(office, [], { expected: false })).toBeNull();
    expect(compute(office, [], { canBeAbsent: false })).toBeNull();
    expect(compute(office, ['11:00', '15:00'], { expected: false })).toMatchObject({ status: 'present', late: 0, early: 0 });
  });
  it('paie une nuit sans la prendre pour une durée négative', () => {
    const slip = (entry: object) => computePayslip({
      month: '2026-03', today: '2026-04-01', baseSalary: 1733.3, hireDate: '2025-01-01', departureDate: null, married: false, children: 0,
      attendance: [{ day, status: 'present', checkIn: '22:00', checkOut: '08:00', ...entry }], leaves: [], loans: [], expenses: [], holidays: [], items: [],
    }, DEFAULT_SETTINGS).counts.overtimeHours;
    expect(slip({ worked: 600 })).toBe(2);
    expect(slip({})).toBe(1);
  });
});

describe('lecture de fichiers', () => {
  const read = async (content: string | Buffer) => {
    const table = await readTable(Buffer.from(content as string));
    const mapping = guessMapping(table);
    return { mapping, ...toPunches(table, mapping) };
  };
  it('lit le fichier attlog.dat d’une clé USB', async () => {
    const { punches } = await read('        1\t2026-03-02 08:58:11\t1\t0\t1\t0\r\n       12\t2026-03-02 09:20:00\t1\t0\t1\t0\r\n');
    expect(punches).toEqual([{ pin: '1', at: '2026-03-02T08:58:11' }, { pin: '12', at: '2026-03-02T09:20:00' }]);
  });
  it('lit un CSV français, titres, guillemets et zéros compris', async () => {
    const { punches } = await read('\ufeffRapport de mars;;;\nMatricule;Nom;Date;Arrivée;Départ;Heures travaillées\n0007;"Ali; Ben";02/03/2026;22:01;06:03;08:02\n0008;Sana;03/03/2026;;;\n');
    expect(punches).toEqual([{ pin: '7', at: '2026-03-02T22:01:00' }, { pin: '7', at: '2026-03-03T06:03:00' }]);
  });
  it('reconnaît les dates américaines et l’heure sur douze', async () => {
    const { punches, order } = await read('AC-No.,Name,Time\n5,Ali,3/2/2026 8:05 AM\n5,Ali,3/25/2026 12:10 PM\n5,Ali,3/25/2026 12:10 AM\n');
    expect(order).toBe('mja');
    expect(punches.map((p) => p.at)).toEqual(['2026-03-02T08:05:00', '2026-03-25T12:10:00', '2026-03-25T00:10:00']);
  });
  it('lit Excel avec de vraies dates et heures', async () => {
    const stamp = new Date('2026-03-02T08:58:00Z');
    const file = await writeExcelFile([
      [{ value: 'ID' }, { value: 'Date et heure' }], [{ value: 7, type: Number }, { value: stamp, type: Date, format: 'dd/mm/yyyy hh:mm' }],
    ]).toBuffer();
    expect((await read(file)).punches).toEqual([{ pin: '7', at: '2026-03-02T08:58:00' }]);
    const split = await writeExcelFile([
      [{ value: 'ID' }, { value: 'Date' }, { value: 'Entrée' }], [{ value: 7, type: Number }, { value: new Date('2026-03-02'), type: Date, format: 'dd/mm/yyyy' }, { value: 8.5 / 24, type: Number, format: 'hh:mm' }],
    ]).toBuffer();
    expect((await read(split)).punches).toEqual([{ pin: '7', at: '2026-03-02T08:30:00' }]);
  });
  it('explique ce qu’elle ne sait pas lire et compte les lignes fausses', async () => {
    await expect(read(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0]))).rejects.toThrow('.xls');
    await expect(read('bonjour\nmonde')).rejects.toThrow('Aucune date');
    expect(await read('ID;Date;Heure\n1;02/03/2026;08:00\n1;31/02/2026;08:00\n;03/03/2026;08:00')).toMatchObject({ invalid: 2, invalidRows: [3, 4] });
  });
});

// --- Fausse pointeuse : elle suit le protocole tel que documenté par les bibliothèques libres. ---
const encodeTime = (iso: string) => {
  const [y, mo, d, h, mi, s] = iso.split(/\D/).map(Number) as [number, number, number, number, number, number];
  return ((y % 100) * 12 * 31 + (mo - 1) * 31 + d - 1) * 86_400 + (h * 60 + mi) * 60 + s;
};
interface Fake { punches: { pin: string; at: string }[]; users: { pin: string; name: string }[]; layout: 40 | 16 | 8; key?: Buffer; legacy?: boolean }
function answers(fake: Fake) {
  let buffer = Buffer.alloc(0);
  let authorized = !fake.key;
  const prefixed = (rows: Buffer[]) => { const body = Buffer.concat(rows); const top = Buffer.alloc(4); top.writeUInt32LE(body.length); return Buffer.concat([top, body]); };
  const users = () => prefixed(fake.users.map((u, i) => {
    const b = Buffer.alloc(fake.layout === 40 ? 72 : 28);
    b.writeUInt16LE(i + 1, 0);
    if (fake.layout === 40) { b.write(u.name, 11); b.write(u.pin, 48); } else { b.write(u.name.slice(0, 8), 8); b.writeUInt32LE(Number(u.pin), 24); }
    return b;
  }));
  const logs = () => prefixed(fake.punches.map((p) => {
    const b = Buffer.alloc(fake.layout);
    if (fake.layout === 40) { b.write(p.pin, 2); b.writeUInt32LE(encodeTime(p.at), 27); }
    if (fake.layout === 16) { b.writeUInt32LE(Number(p.pin), 0); b.writeUInt32LE(encodeTime(p.at), 4); }
    if (fake.layout === 8) { b.writeUInt16LE(fake.users.findIndex((u) => u.pin === p.pin) + 1, 0); b.writeUInt32LE(encodeTime(p.at), 3); }
    return b;
  }));
  const size = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const inPieces = (data: Buffer): [number, Buffer][] => {
    const out: [number, Buffer][] = [[1500, size(data.length)]];
    for (let i = 0; i < data.length; i += 1000) out.push([1501, data.subarray(i, i + 1000)]);
    return [...out, [2000, Buffer.alloc(0)]];
  };
  return (packet: Buffer): Buffer[] => {
    const command = packet.readUInt16LE(0);
    const data = packet.subarray(8);
    const reply = (): [number, Buffer][] => {
      if (command === 1000) return [[authorized ? 2000 : 2005, Buffer.alloc(0)]];
      if (command === 1102) { authorized = data.equals(fake.key!); return [[authorized ? 2000 : 2005, Buffer.alloc(0)]]; }
      if (command === 11) return [[2000, Buffer.from('~SerialNumber=TEST123\0')]];
      if (command === 201) return [[2000, size(encodeTime('2026-03-05T10:00:00'))]];
      if (command === 50) { const b = Buffer.alloc(80); b.writeInt32LE(fake.users.length, 16); b.writeInt32LE(fake.punches.length, 32); return [[2000, b]]; }
      if (command === 1503) {
        if (fake.legacy) return [[2001, Buffer.alloc(0)]];
        buffer = data.readInt16LE(1) === 9 ? users() : logs();
        return [[2000, Buffer.concat([Buffer.from([0]), size(buffer.length), Buffer.alloc(4)])]];
      }
      if (command === 1504) return inPieces(buffer.subarray(data.readInt32LE(0), data.readInt32LE(0) + data.readInt32LE(4)));
      if (command === 9) return inPieces(users());
      if (command === 13) return inPieces(logs());
      return [[2000, Buffer.alloc(0)]];
    };
    return reply().map(([code, body]) => {
      const head = Buffer.alloc(8);
      head.writeUInt16LE(code, 0);
      head.writeUInt16LE(4321, 4);
      head.writeUInt16LE(packet.readUInt16LE(6), 6);
      return Buffer.concat([head, body]);
    });
  };
}
async function fakeTcp(fake: Fake): Promise<{ port: number; close: () => void }> {
  const server = net.createServer((socket) => {
    const answer = answers(fake);
    let pending = Buffer.alloc(0);
    socket.on('error', () => undefined);
    socket.on('data', (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 8 && pending.length >= 8 + pending.readUInt32LE(4)) {
        const end = 8 + pending.readUInt32LE(4);
        for (const packet of answer(pending.subarray(8, end))) {
          const top = Buffer.from([0x50, 0x50, 0x82, 0x7d, 0, 0, 0, 0]);
          top.writeUInt32LE(packet.length, 4);
          socket.write(Buffer.concat([top, packet]));
        }
        pending = pending.subarray(end);
      }
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { port: (server.address() as AddressInfo).port, close: () => server.close() };
}

describe('protocole ZKTeco', () => {
  const users = [{ pin: '101', name: 'Ali' }, { pin: '102', name: 'Sana' }];
  const many = Array.from({ length: 3000 }, (_, i) => ({ pin: i % 2 ? '101' : '102', at: `2026-03-0${1 + (i % 9)}T0${i % 10}:${String(i % 60).padStart(2, '0')}:07` }));

  it('décode les dates', () => expect(decodeTime(encodeTime('2026-12-31T23:59:58'))).toBe('2026-12-31T23:59:58'));
  for (const layout of [40, 16, 8] as const) {
    it(`lit tous les pointages, lignes de ${layout} octets`, async () => {
      const device = await fakeTcp({ punches: many, users, layout });
      const content = await readDevice({ host: '127.0.0.1', port: device.port, protocol: 'tcp', commKey: 0 });
      device.close();
      expect(content).toMatchObject({ serial: 'TEST123', time: '2026-03-05T10:00:00', users });
      expect(content.punches).toEqual(many);
    });
  }
  it('lit un ancien appareil en UDP, sans lecture par morceaux', async () => {
    const socket = dgram.createSocket('udp4');
    const answer = answers({ punches: many.slice(0, 50), users, layout: 16, legacy: true });
    socket.on('message', (m, from) => { for (const p of answer(m)) socket.send(p, from.port, from.address); });
    await new Promise<void>((done) => socket.bind(0, '127.0.0.1', done));
    const content = await readDevice({ host: '127.0.0.1', port: socket.address().port, protocol: 'udp', commKey: 0 });
    socket.close();
    expect(content.punches).toEqual(many.slice(0, 50));
  });
  it('se présente avec la Comm Key et signale un refus', async () => {
    // Calcul de référence, fait à part : clé 1234, session 4321.
    const device = await fakeTcp({ punches: [], users, layout: 40, key: Buffer.from('41363269', 'hex') });
    const address = { host: '127.0.0.1', port: device.port, protocol: 'tcp' as const };
    expect((await readDevice({ ...address, commKey: 1234 })).users).toEqual(users);
    await expect(readDevice({ ...address, commKey: 1 })).rejects.toThrow('EACCES');
    device.close();
  });
});

describe('pointeuse dans l’application', () => {
  const url = new URL(config.databaseUrl());
  url.pathname = '/rh_test_pointeuse';
  let pool: pg.Pool;
  let app: ReturnType<typeof createApp>;
  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const as = (who: string) => {
    const send = (method: 'get' | 'post' | 'put' | 'delete') => (path: string, body?: object) => {
      const r = request(app)[method](path).set('Authorization', `Bearer ${tokens[who]}`);
      return body ? r.send(body) : r;
    };
    return { get: send('get'), post: send('post'), put: send('put'), del: send('delete') };
  };
  const today = now().day;
  /** Lundi d'une semaine entièrement passée. */
  const monday = addDays(today, -7 - (weekday(today) - 1));
  const base = { since: addDays(monday, -14), markAbsent: true, pairing: 'premier_dernier', duplicateMinutes: 3, countEarly: false, appClock: 'tous' };
  const setup = (extra: object = {}) => as('admin').put('/api/timeclock/settings', { ...base, mode: 'appareils', ...extra });
  const entry = async (who: string, day: string) => (await pool.query(
    `SELECT status, to_char(check_in, 'HH24:MI') AS "in", to_char(check_out, 'HH24:MI') AS out, worked_minutes AS worked, late_minutes AS late, source
       FROM attendance WHERE employee_id = $1 AND day = $2`, [ids[who], day])).rows[0];
  const associate = (who: string, clockId: string | null, release = false) => as('admin').put(`/api/timeclock/people/${ids[who]}/clock-id`, { clockId, release });
  const device = async (body: object) => {
    const res = await as('admin').post('/api/timeclock/devices', { name: 'Entrée', isActive: true, ...body });
    expect(res.status).toBe(201);
    return res.body.id as string;
  };
  const push = (path: string, body = '') => request(app).post(`/iclock/${path}`).set('Content-Type', 'text/plain').send(body);

  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: config.databaseUrl() });
    await admin.connect();
    await admin.query('DROP DATABASE IF EXISTS rh_test_pointeuse WITH (FORCE)');
    await admin.query('CREATE DATABASE rh_test_pointeuse');
    await admin.end();
    await migrate(url.href);
    pool = createPool(url.href);
    app = createApp(pool);
    const hash = await bcrypt.hash('motdepasse-de-test', 4);
    for (const [name, role, first, last] of [['admin', 'admin_rh', 'Ada', 'Admin'], ['chef', 'manager', 'Karim', 'Chef'],
      ['jour', 'employe', 'Sami', 'Gharbi'], ['nuit', 'employe', 'Omar', 'Zouari'], ['autre', 'employe', 'Rim', 'Autre']]) {
      const { rows } = await pool.query(
        `INSERT INTO employees (first_name, last_name, email, job_title, role, hire_date, password_hash, must_change_password)
         VALUES ($1, $2, $3, 'Poste', $4, '2020-01-01', $5, false) RETURNING id`, [first, last, `${name}@test.fr`, role, hash]);
      ids[name!] = rows[0].id;
      tokens[name!] = (await request(app).post('/api/auth/login').send({ email: `${name}@test.fr`, password: 'motdepasse-de-test' })).body.accessToken;
    }
  });
  afterAll(() => pool.end());

  it('réserve les réglages aux RH', async () => {
    for (const who of ['chef', 'jour']) {
      expect((await as(who).get('/api/timeclock')).status).toBe(403);
      expect((await as(who).put(`/api/timeclock/people/${ids.jour}/clock-id`, { clockId: '9' })).status).toBe(403);
    }
    const { body } = await as('admin').get('/api/timeclock');
    expect(body.settings.mode).toBe('aucune');
    expect(body.shifts.map((s: Shift) => s.name)).toEqual(['Journée', 'Nuit']);
  });

  it('n’accepte rien tant que la pointeuse est désactivée', async () => {
    const id = await device({ model: 'zk_adms', connection: 'push', serial: 'ABC123' });
    expect((await push('cdata?SN=ABC123&table=ATTLOG', `1\t${monday} 09:00:00\t0`)).status).toBe(403);
    expect((await as('admin').post('/api/timeclock/import')).status).toBe(409);
    expect((await pool.query('SELECT 1 FROM punches')).rowCount).toBe(0);
    await as('admin').del(`/api/timeclock/devices/${id}`);
    expect((await setup()).status).toBe(204);
  });

  it('contrôle les appareils selon leur type', async () => {
    const add = (body: object) => as('admin').post('/api/timeclock/devices', { name: 'Test', ...body });
    expect((await add({ model: 'zk_usb', connection: 'direct', host: '10.0.0.1' })).status).toBe(400);
    expect((await add({ model: 'zk_reseau', connection: 'agent' })).body.message).toContain('Adresse IP');
    expect((await add({ model: 'zk_adms', connection: 'push' })).body.message).toContain('série');
    expect((await add({ model: 'zk_reseau', connection: 'direct', host: 'http://x' })).status).toBe(400);
  });

  it('reçoit les pointages envoyés par l’appareil, une seule fois', async () => {
    await device({ model: 'zk_adms', connection: 'push', serial: 'ABC123' });
    expect((await request(app).get('/iclock/cdata?SN=INCONNU&options=all')).status).toBe(403);
    const hello = await request(app).get('/iclock/cdata?SN=ABC123&options=all&pushver=2.4.1');
    expect(hello.text).toContain('GET OPTION FROM: ABC123');
    expect(hello.text).toContain('TimeZone=1\n');
    await associate('jour', '007');
    const log = [`7\t${monday} 09:30:12\t0\t1`, `7\t${monday} 18:00:00\t1\t1`, `55\t${monday} 08:00:00\t0\t1`, `7\t${addDays(today, 30)} 08:00:00\t0\t1`].join('\n');
    for (let i = 0; i < 2; i++) expect((await push('cdata?SN=ABC123&table=ATTLOG&Stamp=4567', log)).text).toBe('OK: 4');
    expect((await pool.query('SELECT 1 FROM punches')).rowCount).toBe(3);
    expect(await entry('jour', monday)).toEqual({ status: 'retard', in: '09:30', out: '18:00', worked: 450, late: 30, source: 'pointeuse' });
    expect((await request(app).get('/iclock/cdata?SN=ABC123')).text).toContain('ATTLOGStamp=4567');
    // Les noms aident à associer ; le mot de passe envoyé avec n'est pas gardé.
    await push('cdata?SN=ABC123&table=OPERLOG', 'USER PIN=55\tName=ZOUARI Omar\tPri=0\tPasswd=9876\nFP PIN=55\tFID=1\tTMP=xxxx');
    const { unknown } = (await as('admin').get('/api/timeclock/people')).body;
    expect(unknown).toEqual([{ pin: '55', name: 'ZOUARI Omar', count: 1, last: `${monday} 08:00`, suggestion: ids.nuit }]);
  });

  it('limite un appareil à son adresse Internet', async () => {
    const [found] = (await as('admin').get('/api/timeclock')).body.devices;
    await as('admin').put(`/api/timeclock/devices/${found.id}`, { ...found, allowedIp: '203.0.113.9' });
    expect((await push('cdata?SN=ABC123&table=ATTLOG', `7\t${monday} 12:00:00\t0`)).status).toBe(403);
    await as('admin').put(`/api/timeclock/devices/${found.id}`, { ...found, allowedIp: null });
  });

  it('marque les absences seulement quand des pointages sont arrivés ce jour-là', async () => {
    const [tuesday, wednesday, thursday, friday] = [1, 2, 3, 4].map((n) => addDays(monday, n)) as [string, string, string, string];
    await pool.query("INSERT INTO holidays (day, name) VALUES ($1, 'Test')", [thursday]);
    await pool.query("INSERT INTO leave_requests (employee_id, type, start_date, end_date, days, status) VALUES ($1, 'conge_paye', $2, $2, 1, 'approuve')", [ids.jour, friday]);
    await push('cdata?SN=ABC123&table=ATTLOG', [tuesday, thursday, friday].map((d) => `99\t${d} 08:00:00\t0`).join('\n'));
    expect(await entry('jour', tuesday)).toMatchObject({ status: 'absent' });
    expect(await entry('jour', wednesday)).toBeUndefined();
    expect(await entry('jour', thursday)).toBeUndefined();
    expect(await entry('jour', friday)).toBeUndefined();
    // Personne d'autre n'est touché : ceux qui n'utilisent pas la pointeuse gardent leur feuille vide.
    expect(await entry('autre', tuesday)).toBeUndefined();
    // Un pointage arrivé en retard corrige l'absence.
    await push('cdata?SN=ABC123&table=ATTLOG', `7\t${tuesday} 09:00:00\t0\n7\t${tuesday} 18:00:00\t0`);
    expect(await entry('jour', tuesday)).toMatchObject({ status: 'present', worked: 480 });
  });

  it('calcule l’équipe de nuit, associée après coup', async () => {
    const { shifts } = (await as('admin').get('/api/timeclock')).body;
    await pool.query('DELETE FROM punches WHERE pin = $1', ['55']);
    const nights = [0, 1].flatMap((n) => [`55\t${addDays(monday, n)} 22:20:00`, `55\t${addDays(monday, n + 1)} 06:01:00`]);
    await push('cdata?SN=ABC123&table=ATTLOG', nights.join('\n'));
    await as('admin').put(`/api/timeclock/people/${ids.nuit}/shift`, { shiftId: shifts[1].id, startDate: addDays(monday, -7) });
    expect((await associate('nuit', '55')).status).toBe(204);
    for (const n of [0, 1]) expect(await entry('nuit', addDays(monday, n))).toEqual({ status: 'retard', in: '22:20', out: '06:01', worked: 461, late: 20, source: 'pointeuse' });
    expect((await associate('autre', '55')).status).toBe(409);
    expect((await as('admin').del(`/api/timeclock/shifts/${shifts[1].id}`)).status).toBe(409);
    expect((await as('admin').del(`/api/timeclock/shifts/${shifts[0].id}`)).status).toBe(409);
  });

  it('garde les saisies à la main, jusqu’à ce qu’on revienne au calcul', async () => {
    const put = (who: string, body: object) => as('admin').put('/api/attendance', { employeeId: ids[who], day: monday, status: 'present', ...body });
    expect((await put('jour', { checkIn: '18:00', checkOut: '08:00' })).status).toBe(409);
    expect((await put('nuit', { checkIn: '22:00', checkOut: '06:00' })).status).toBe(204);
    expect((await put('jour', { checkIn: '09:00', checkOut: '18:00', note: 'Badge oublié' })).status).toBe(204);
    await as('admin').post('/api/timeclock/recompute', { from: monday });
    expect(await entry('jour', monday)).toMatchObject({ status: 'present', in: '09:00', worked: null, source: 'manuel' });
    expect((await as('chef').del(`/api/attendance/${ids.jour}/${monday}`)).status).toBe(404);
    for (const who of ['jour', 'nuit']) expect((await as('admin').del(`/api/attendance/${ids[who]}/${monday}`)).status).toBe(204);
    expect(await entry('jour', monday)).toMatchObject({ status: 'retard', in: '09:30', source: 'pointeuse' });
    expect(await entry('nuit', monday)).toMatchObject({ in: '22:20', out: '06:01' });
  });

  it('résume le mois et l’exporte', async () => {
    const month = monday.slice(0, 7);
    const { body } = await as('admin').get(`/api/attendance/summary?month=${month}`);
    const line = body.find((p: { employeeId: string }) => p.employeeId === ids.jour);
    expect(line.lateDays).toBe(1);
    expect(line.late).toBe(30);
    expect(line.worked).toBeGreaterThanOrEqual(450);
    expect((await as('chef').get(`/api/attendance/summary?month=${month}`)).body).toEqual([]);
    expect((await as('jour').get(`/api/attendance/summary?month=${month}`)).status).toBe(403);
    expect((await as('admin').get(`/api/attendance/export?month=${month}`)).status).toBe(200);
  });

  it('libère les pointages d’un numéro saisi par erreur, sinon les garde', async () => {
    await associate('nuit', null);
    expect(await entry('nuit', monday)).toMatchObject({ in: '22:20' });
    await associate('autre', '55');
    expect(await entry('autre', monday)).toBeUndefined();
    await associate('autre', null);
    await associate('nuit', '55');
    await associate('nuit', null, true);
    expect(await entry('nuit', monday)).toBeUndefined();
    await associate('nuit', '55');
    expect(await entry('nuit', monday)).toMatchObject({ in: '22:20' });
  });

  it('importe un fichier après un aperçu', async () => {
    const day = addDays(monday, -7);
    const matricule = (await pool.query('SELECT matricule FROM employees WHERE id = $1', [ids.autre])).rows[0].matricule;
    const file = `Numéro;Date;Arrivée;Départ\n7;${day};09:05;18:00\n${matricule};${day};09:00;18:00\n404;${day};09:00;18:00\n`;
    const send = (query: string, body = file) => request(app).post(`/api/timeclock/import${query}`)
      .set('Authorization', `Bearer ${tokens.admin}`).set('Content-Type', 'application/octet-stream').send(Buffer.from(body));
    const preview = await send('');
    expect(preview.body).toMatchObject({ mapping: { pin: 0, date: 1, times: [2, 3] }, punches: 6, people: 3, unknown: ['404'], from: day, beforeSince: 0 });
    expect(await entry('jour', day)).toBeUndefined();
    expect((await send('?apply=1&pin=0&date=1&times=2,3&order=auto')).body).toEqual({ received: 6, added: 6, rejected: 0, unknown: 2 });
    expect(await entry('jour', day)).toMatchObject({ in: '09:05', worked: 475, status: 'present' });
    expect(await entry('autre', day)).toMatchObject({ in: '09:00', worked: 480 });
    expect((await send('?apply=1')).body.added).toBe(0);
    expect((await send('?pin=99')).status).toBe(400);
    expect((await as('admin').get('/api/timeclock/import/template')).status).toBe(200);
  });

  it('lit une pointeuse directement, puis par le programme du PC', async () => {
    const day = addDays(monday, -8);
    const punches = [{ pin: '7', at: `${day}T10:00:00` }, { pin: '7', at: `${day}T12:00:00` }];
    const fake = await fakeTcp({ punches, users: [{ pin: '7', name: 'Sami' }], layout: 40 });
    const address = { model: 'zk_reseau', host: '127.0.0.1', port: fake.port, protocol: 'tcp' };
    const direct = await device({ ...address, connection: 'direct', name: 'Direct' });
    expect((await as('admin').post(`/api/timeclock/devices/${direct}/test`)).body).toMatchObject({ serial: 'TEST123' });
    expect((await as('admin').post(`/api/timeclock/devices/${direct}/sync`)).body).toEqual({ added: 2, unknown: 0, total: 2 });
    expect(await entry('jour', day)).toMatchObject({ in: '10:00', out: '12:00', worked: 120, late: 0 });

    punches.push({ pin: '7', at: `${day}T13:00:00` });
    const agent = await device({ ...address, connection: 'agent', name: 'Programme' });
    const server = app.listen(0, '127.0.0.1');
    await new Promise((done) => server.once('listening', done));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const { program } = (await as('admin').post(`/api/timeclock/devices/${agent}/program`, { url: origin })).body;
    const dir = await mkdtemp(join(tmpdir(), 'pointeuse-'));
    await writeFile(join(dir, 'pointeuse.mjs'), program);
    const run = await new Promise<{ code: number | null; out: string }>((done) => {
      const child = spawn(process.execPath, [join(dir, 'pointeuse.mjs'), '--une-fois']);
      let out = '';
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { out += d; });
      child.on('close', (code) => done({ code, out }));
    });
    await rm(dir, { recursive: true });
    fake.close();
    server.close();
    expect(run.out).toContain('1 nouveau(x)');
    expect(run.code).toBe(0);
    expect(await entry('jour', day)).toMatchObject({ out: '13:00' });

    // Appareil éteint : une phrase claire, notée aussi sur sa fiche.
    const started = Date.now();
    const off = await as('admin').post(`/api/timeclock/devices/${direct}/sync`);
    expect(off.status).toBe(502);
    expect(off.body.message).toContain('refuse la connexion');
    expect(Date.now() - started).toBeLessThan(6000);
  }, 30_000);

  it('accepte un autre logiciel par sa clé, jusqu’à son remplacement', async () => {
    const id = await device({ model: 'autre', connection: 'api', name: 'Logiciel' });
    const { key } = (await as('admin').post(`/api/timeclock/devices/${id}/key`)).body;
    const send = (k: string, body: object) => request(app).post('/api/clock').set('Authorization', `Bearer ${k}`).send(body);
    const body = { punches: [{ pin: 7, at: `${addDays(monday, -9)} 08:00` }] };
    expect((await send('ptg_faux', body)).status).toBe(401);
    expect((await send(key, { punches: [{ pin: 7, at: '2026-02-31 08:00' }] })).status).toBe(400);
    expect((await send(key, body)).body).toMatchObject({ added: 1 });
    await as('admin').post(`/api/timeclock/devices/${id}/key`);
    expect((await send(key, body)).status).toBe(401);
    expect(JSON.stringify((await as('admin').get('/api/timeclock')).body)).not.toContain('ptg_');
  });

  it('ferme le pointage dans l’application selon le réglage', async () => {
    await setup({ appClock: 'teletravail' });
    expect((await as('chef').post('/api/attendance/check-in', {})).status).toBe(403);
    expect((await as('chef').post('/api/attendance/check-in', { remote: true })).status).toBe(201);
    expect((await as('chef').get('/api/attendance/me')).body).toMatchObject({ appClock: 'teletravail', today: { status: 'teletravail' } });
    await setup({ appClock: 'aucun' });
    expect((await as('autre').post('/api/attendance/check-in', { remote: true })).status).toBe(403);
  });
});
