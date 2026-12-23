import { createHash, randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Router, type Response } from 'express';
import jwt from 'jsonwebtoken';
import type pg from 'pg';
import { z } from 'zod';
import { findAccount, requireAuth, type Account } from '../auth.js';
import { config } from '../config.js';
import { transaction } from '../db/pool.js';
import { HttpError } from '../errors.js';
import { record } from '../history.js';
import { limit } from '../rateLimit.js';
import { email, newPassword } from '../validation.js';

const COOKIE = 'refresh_token';
const REFRESH_DAYS = 30;
const cookieOptions = {
  httpOnly: true, sameSite: 'strict' as const, secure: config.production, path: '/api/auth',
};
// Comparé quand l'e-mail est inconnu, pour ne pas révéler son existence par le temps de réponse.
const DUMMY_HASH = bcrypt.hashSync(randomBytes(16).toString('hex'), 12);

const loginSchema = z.object({ email, password: z.string().min(1, 'Mot de passe requis.').max(200) });
const changeSchema = z.object({ currentPassword: z.string().min(1, 'Mot de passe actuel requis.').max(200), newPassword });

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

const publicUser = (a: Account) => ({
  id: a.id, firstName: a.firstName, lastName: a.lastName, email: a.email, role: a.role,
  jobTitle: a.jobTitle, mustChangePassword: a.mustChangePassword, closedPages: a.closedPages,
});

export function authRouter(pool: pg.Pool): Router {
  const router = Router();
  const limiter = limit(20, 'Trop de tentatives. Réessayez dans quelques minutes.');

  async function openSession(res: Response, id: string) {
    const account = await findAccount(pool, id);
    if (!account) throw new HttpError(401, 'Veuillez vous connecter.');
    if (!account.isActive) throw new HttpError(403, 'Ce compte est désactivé.');
    const refresh = randomBytes(32).toString('hex');
    await pool.query('DELETE FROM refresh_tokens WHERE employee_id = $1 AND expires_at <= now()', [id]);
    await pool.query(
      `INSERT INTO refresh_tokens (token_hash, employee_id, expires_at)
       VALUES ($1, $2, now() + make_interval(days => $3))`,
      [sha256(refresh), id, REFRESH_DAYS],
    );
    res.cookie(COOKIE, refresh, { ...cookieOptions, maxAge: REFRESH_DAYS * 86_400_000 });
    const accessToken = jwt.sign({ sub: id, pv: account.passwordVersion }, config.jwtSecret(), { expiresIn: '15m' });
    return { accessToken, user: publicUser(account) };
  }

  router.post('/login', ...limiter, async (req, res) => {
    const data = loginSchema.parse(req.body);
    const { rows } = await pool.query(
      'SELECT id, password_hash FROM employees WHERE lower(email) = lower($1)', [data.email],
    );
    const found = rows[0];
    const valid = await bcrypt.compare(data.password, found?.password_hash ?? DUMMY_HASH);
    if (!found || !valid) throw new HttpError(401, 'E-mail ou mot de passe incorrect.');
    res.json(await openSession(res, found.id));
  });

  // Chaque jeton de rafraîchissement ne sert qu'une fois.
  async function consume(token: unknown): Promise<string | undefined> {
    if (typeof token !== 'string') return undefined;
    const { rows } = await pool.query(
      'DELETE FROM refresh_tokens WHERE token_hash = $1 RETURNING employee_id, expires_at > now() AS valid',
      [sha256(token)],
    );
    return rows[0]?.valid ? rows[0].employee_id : undefined;
  }

  router.post('/refresh', async (req, res) => {
    const id = await consume(req.cookies?.[COOKIE]);
    if (!id) {
      res.clearCookie(COOKIE, cookieOptions);
      throw new HttpError(401, 'Session expirée.');
    }
    res.json(await openSession(res, id));
  });

  router.post('/logout', async (req, res) => {
    await consume(req.cookies?.[COOKIE]);
    res.clearCookie(COOKIE, cookieOptions).status(204).end();
  });

  router.post('/password', ...limiter, requireAuth(pool), async (req, res) => {
    const data = changeSchema.parse(req.body);
    const id = req.account!.id;
    const { rows } = await pool.query('SELECT password_hash FROM employees WHERE id = $1', [id]);
    if (!(await bcrypt.compare(data.currentPassword, rows[0].password_hash))) {
      throw new HttpError(400, 'Le mot de passe actuel est incorrect.');
    }
    if (data.currentPassword === data.newPassword) throw new HttpError(400, 'Choisissez un mot de passe différent.');
    const hash = await bcrypt.hash(data.newPassword, 12);
    await transaction(pool, async (client) => {
      await client.query(
        `UPDATE employees SET password_hash = $2, password_version = password_version + 1,
                must_change_password = false WHERE id = $1`,
        [id, hash],
      );
      await client.query('DELETE FROM refresh_tokens WHERE employee_id = $1', [id]);
      await record(client, id, 'mot_de_passe', id);
    });
    res.json(await openSession(res, id));
  });

  return router;
}
