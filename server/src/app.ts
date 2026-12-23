import cookieParser from 'cookie-parser';
import express, { type ErrorRequestHandler } from 'express';
import helmet from 'helmet';
import type pg from 'pg';
import { ZodError } from 'zod';
import { now } from './clock.js';
import { page } from './auth.js';
import { config } from './config.js';
import { HttpError } from './errors.js';
import { attendanceRouter } from './routes/attendance.js';
import { authRouter } from './routes/auth.js';
import { clockRouter } from './routes/clock.js';
import { contractsRouter } from './routes/contracts.js';
import { dashboardRouter } from './routes/dashboard.js';
import { departmentsRouter } from './routes/departments.js';
import { documentsRouter } from './routes/documents.js';
import { employeesRouter } from './routes/employees.js';
import { expensesRouter } from './routes/expenses.js';
import { holidaysRouter } from './routes/holidays.js';
import { iclockRouter } from './routes/iclock.js';
import { leavesRouter } from './routes/leaves.js';
import { loansRouter } from './routes/loans.js';
import { notificationsRouter } from './routes/notifications.js';
import { overtimeRouter } from './routes/overtime.js';
import { payrollRouter } from './routes/payroll.js';
import { requestsRouter } from './routes/requests.js';
import { reviewsRouter } from './routes/reviews.js';
import { timeclockRouter } from './routes/timeclock.js';
import { usersRouter } from './routes/users.js';

export function createApp(pool: pg.Pool) {
  const app = express();
  app.set('trust proxy', config.trustProxy);
  app.use(helmet());
  // Avant la lecture du JSON : ces appareils envoient du texte.
  app.use('/iclock', iclockRouter(pool));
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());
  app.use('/api', (_req, res, next) => {
    // Données personnelles : jamais mises en cache par un intermédiaire.
    res.set('Cache-Control', 'no-store');
    // L'interface se règle sur ce jour, pas sur l'horloge de l'appareil.
    res.set('X-Server-Day', now().day);
    next();
  });

  app.get('/api/health', async (_req, res) => {
    try {
      await pool.query('SELECT 1');
      res.json({ status: 'ok' });
    } catch {
      res.status(503).json({ status: 'base indisponible' });
    }
  });

  app.use('/api/auth', authRouter(pool));
  app.use('/api/employees', employeesRouter(pool));
  app.use('/api/clock', clockRouter(pool));
  app.use('/api/contracts', contractsRouter(pool));
  app.use('/api/departments', departmentsRouter(pool));
  app.use('/api/documents', documentsRouter(pool));
  app.use('/api/expenses', page('paie'), expensesRouter(pool));
  app.use('/api/holidays', holidaysRouter(pool));
  app.use('/api/leaves', page('conges'), leavesRouter(pool));
  app.use('/api/attendance', page('presences'), attendanceRouter(pool));
  app.use('/api/dashboard', dashboardRouter(pool));
  app.use('/api/loans', page('paie'), loansRouter(pool));
  app.use('/api/notifications', notificationsRouter(pool));
  app.use('/api/overtime', page('presences'), overtimeRouter(pool));
  app.use('/api/payroll', page('paie'), payrollRouter(pool));
  app.use('/api/requests', page('demandes'), requestsRouter(pool));
  app.use('/api/reviews', page('evaluations'), reviewsRouter(pool));
  app.use('/api/timeclock', timeclockRouter(pool));
  app.use('/api/users', usersRouter(pool));

  app.use('/api', (_req, res) => {
    res.status(404).json({ message: 'Ressource introuvable' });
  });

  const onError: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error instanceof ZodError) {
      res.status(400).json({ message: error.issues[0]?.message ?? 'Données invalides.' });
    } else if (error instanceof HttpError) {
      res.status(error.status).json({ message: error.message, code: error.code });
    } else if (error?.constraint === 'contracts_no_overlap') {
      res.status(409).json({ message: 'Un autre contrat couvre déjà ces dates.' });
    } else if (error?.code === '23P01') {
      res.status(409).json({ message: 'Une demande existe déjà sur ces dates.' });
    } else if (error?.code === '23514') {
      res.status(409).json({ message: 'Valeurs incohérentes (vérifiez les heures et les dates).' });
    } else if (error?.type === 'entity.too.large') {
      res.status(413).json({ message: 'Fichier trop lourd : 2 Mo au maximum.' });
    } else if (error?.status >= 400 && error?.status < 500) {
      res.status(error.status).json({ message: 'Requête invalide.' });
    } else {
      console.error(error);
      res.status(500).json({ message: 'Une erreur est survenue.' });
    }
  };
  app.use(onError);

  return app;
}
