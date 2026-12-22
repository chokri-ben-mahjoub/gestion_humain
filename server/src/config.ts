import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

dotenv.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)), quiet: true });

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Variable d'environnement manquante : ${name}`);
  return value;
}

export const config = {
  port: Number(process.env.PORT ?? 3001),
  host: process.env.HOST ?? '127.0.0.1',
  databaseUrl: () => required('DATABASE_URL'),
  jwtSecret: () => required('JWT_SECRET'),
  timeZone: process.env.APP_TZ || 'Africa/Tunis',
  /** Render définit cette variable : ses en-têtes d'adresse sont alors fiables. */
  onRender: process.env.RENDER === 'true',
  trustProxy: Number(process.env.TRUST_PROXY ?? 0),
  production: process.env.NODE_ENV === 'production',
};
