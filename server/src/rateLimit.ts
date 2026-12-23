import type { Request, RequestHandler } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { config } from './config.js';

const WINDOW = 15 * 60_000;
// Plafond par connexion, partagé par les visiteurs relayés par une même adresse Vercel.
const CONNECTION_FACTOR = 20;

const header = (req: Request, name: string) => req.get(name)?.split(',')[0]?.trim() || undefined;

/** Adresse qui se connecte réellement à l'hébergeur (non falsifiable sur Render). */
export const connectionIp = (req: Request) =>
  (config.onRender && header(req, 'cf-connecting-ip')) || req.ip || 'inconnue';

/** Adresse du visiteur, derrière le relais Vercel le cas échéant. */
const clientIp = (req: Request) =>
  (config.onRender && header(req, 'x-vercel-forwarded-for')) || connectionIp(req);

/**
 * Limite par visiteur, doublée d'une limite par connexion : quelqu'un qui contacte Render
 * directement peut inventer l'en-tête de Vercel, mais pas sa propre adresse.
 */
export function limit(max: number, message: string): RequestHandler[] {
  const build = (ceiling: number, key: (req: Request) => string, name: string) => rateLimit({
    windowMs: WINDOW, limit: ceiling, identifier: name,
    standardHeaders: 'draft-8', legacyHeaders: false,
    keyGenerator: (req) => ipKeyGenerator(key(req)),
    message: { message },
  });
  const limiters = [build(max, clientIp, 'visiteur')];
  if (config.onRender) limiters.push(build(max * CONNECTION_FACTOR, connectionIp, 'connexion'));
  return limiters;
}
