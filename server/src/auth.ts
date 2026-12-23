import type { RequestHandler } from 'express';
import jwt from 'jsonwebtoken';
import type pg from 'pg';
import { config } from './config.js';
import { HttpError } from './errors.js';

export type Role = 'admin_rh' | 'manager' | 'employe';

/** Pages que l'administrateur peut fermer à chaque rôle. */
export const PAGES = {
  manager: ['employes', 'conges', 'planning', 'presences', 'paie', 'demandes', 'evaluations'],
  employe: ['conges', 'presences', 'paie', 'demandes', 'evaluations'],
} as const;
export type Page = (typeof PAGES)['manager'][number];

export interface Account {
  id: string;
  role: Role;
  managerId: string | null;
  firstName: string;
  lastName: string;
  email: string;
  jobTitle: string;
  isActive: boolean;
  passwordVersion: number;
  mustChangePassword: boolean;
  /** Pages fermées à son rôle. */
  closedPages: Page[];
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      account?: Account;
      page?: Page;
    }
  }
}

export async function findAccount(pool: pg.Pool, id: string): Promise<Account | undefined> {
  const { rows } = await pool.query<Account>(
    `SELECT id, role, manager_id AS "managerId", first_name AS "firstName", last_name AS "lastName", email,
            job_title AS "jobTitle", is_active AS "isActive", password_version AS "passwordVersion",
            must_change_password AS "mustChangePassword",
            ARRAY(SELECT c.page FROM closed_pages c WHERE c.role = employees.role) AS "closedPages"
       FROM employees WHERE id = $1`,
    [id],
  );
  return rows[0];
}

/** Rattache les routes qui suivent à une page : `requireAuth` les refuse aux rôles à qui elle est fermée. */
export function page(name: Page): RequestHandler {
  return (req, _res, next) => {
    req.page = name;
    next();
  };
}

/** Vérifie le jeton puis l'état actuel du compte et, au besoin, son rôle. */
export function requireAuth(pool: pg.Pool, ...roles: Role[]): RequestHandler {
  return async (req, _res, next) => {
    const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
    let payload: jwt.JwtPayload | undefined;
    try {
      const decoded = jwt.verify(token ?? '', config.jwtSecret(), { algorithms: ['HS256'] });
      payload = typeof decoded === 'string' ? undefined : decoded;
    } catch {
      payload = undefined;
    }
    const account = payload?.sub ? await findAccount(pool, payload.sub) : undefined;
    // Un jeton émis avant un changement de mot de passe n'est plus accepté.
    if (!account || payload?.pv !== account.passwordVersion) throw new HttpError(401, 'Veuillez vous connecter.');
    if (!account.isActive) throw new HttpError(403, 'Ce compte est désactivé.');
    // Le mot de passe provisoire ne sert qu'à en choisir un nouveau.
    if (account.mustChangePassword && !req.originalUrl.startsWith('/api/auth/')) {
      throw new HttpError(403, 'Choisissez d’abord votre nouveau mot de passe.', 'mot_de_passe_a_changer');
    }
    if (roles.length && !roles.includes(account.role)) throw new HttpError(403, 'Accès non autorisé.');
    if (req.page && account.closedPages.includes(req.page)) {
      throw new HttpError(403, 'Cette page n’est pas ouverte à votre rôle.');
    }
    req.account = account;
    next();
  };
}

/**
 * Condition SQL « les fiches que ce compte peut voir », à appliquer à la table employees d'alias `e`.
 * `$n` reçoit l'identifiant du compte.
 */
export function visible(account: Account, n: number): string {
  if (account.role === 'admin_rh') return `$${n}::uuid IS NOT NULL`;
  if (account.role === 'manager') return `(e.id = $${n} OR e.manager_id = $${n})`;
  return `e.id = $${n}`;
}

/** Peut agir sur la personne (valider un congé, saisir une présence). */
export function manages(account: Account, person: { id: string; managerId: string | null }): boolean {
  if (account.role === 'admin_rh') return true;
  return account.role === 'manager' && person.managerId === account.id;
}
