import { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { requireAuth, type Account } from '../auth.js';
import { now } from '../clock.js';
import { transaction } from '../db/pool.js';
import { HttpError } from '../errors.js';
import { notifyDecision, notifyRequest } from '../notify.js';
import { DEFAULT_SETTINGS, loadSettings } from '../payroll/settings.js';
import { renderDocument, type AdminDocument, type DocumentType } from '../requests/pdf.js';
import { optionalId, optionalText, uuid } from '../validation.js';
import { canDecide } from './leaves.js';

const requestSchema = z.object({
  type: z.enum(['attestation_travail', 'attestation_salaire', 'certificat_travail', 'autre'], 'Type invalide.'),
  note: optionalText,
  /** Saisie par les RH au nom d'une personne. */
  employeeId: optionalId,
});
const decisionSchema = z.object({
  decision: z.enum(['approuve', 'refuse'], 'Décision invalide.'),
  comment: optionalText,
});

/** Rassemble le contenu du document, ou explique ce qui manque pour l'établir. */
async function buildDocument(
  db: pg.PoolClient, type: DocumentType, employeeId: string, signatory: Account,
): Promise<AdminDocument> {
  const today = now().day;
  const settings = await loadSettings(db);
  if (!settings.company.name || settings.company.name === DEFAULT_SETTINGS.company.name) {
    throw new HttpError(400, 'Indiquez d’abord le nom de l’entreprise dans Paie, Paramètres.');
  }
  const { rows: [e] } = await db.query(
    `SELECT e.first_name || ' ' || e.last_name AS name, e.matricule, e.job_title AS "jobTitle",
            e.national_id AS "nationalId", e.social_security AS "socialSecurity", e.hire_date AS "hireDate",
            e.departure_date AS "departureDate", e.salary::float8 AS salary,
            coalesce(c.type, e.contract) AS "contractType", c.end_date AS "contractEnd"
       FROM employees e
       LEFT JOIN LATERAL (
         SELECT k.type, k.end_date FROM contracts k WHERE k.employee_id = e.id AND k.start_date <= $2
          ORDER BY k.start_date DESC LIMIT 1) c ON true
      WHERE e.id = $1`, [employeeId, today],
  );
  if (type === 'certificat_travail') {
    if (!e.departureDate) throw new HttpError(400, 'Enregistrez d’abord le départ de cette personne.');
    if (e.departureDate > today) throw new HttpError(400, 'Le certificat s’établit une fois la date de départ atteinte.');
  } else {
    if (e.departureDate && e.departureDate < today) {
      throw new HttpError(400, 'Cette personne a quitté l’entreprise : établissez un certificat de travail.');
    }
    if (e.hireDate > today) throw new HttpError(400, 'Cette personne n’a pas encore commencé.');
  }
  if (type === 'attestation_salaire' && e.salary === null) {
    throw new HttpError(400, 'Définissez d’abord le salaire de base.');
  }
  const { rows: payslips } = type === 'attestation_salaire' ? await db.query(
    `SELECT month, (data->'payslip'->>'gross')::float8 AS gross, 
            -- Les frais remboursés ne sont pas du salaire.
            ((data->'payslip'->>'net')::numeric - coalesce((SELECT sum((r->>'amount')::numeric)
               FROM jsonb_array_elements(data->'payslip'->'reimbursements') r), 0))::float8 AS net
       FROM payslips WHERE employee_id = $1 ORDER BY month DESC LIMIT 3`, [employeeId],
  ) : { rows: [] };
  const { rows: [{ n }] } = await db.query(`SELECT nextval('admin_request_number')::int AS n`);
  const { salary, contractType, contractEnd, ...employee } = e;
  return {
    type,
    reference: `RH-${today.slice(0, 4)}-${String(n).padStart(4, '0')}`,
    issuedOn: today,
    company: settings.company,
    currency: settings.currency,
    employee,
    contract: { type: contractType, endDate: contractEnd },
    signatory: { name: `${signatory.firstName} ${signatory.lastName}`, jobTitle: signatory.jobTitle },
    ...(type === 'attestation_salaire' && { salary: { gross: salary, payslips } }),
  };
}

export function requestsRouter(pool: pg.Pool): Router {
  const router = Router();
  const admin = requireAuth(pool, 'admin_rh');

  /** `scope=miennes` : les miennes. `scope=toutes` : celles de tout le monde, pour les RH. */
  router.get('/', requireAuth(pool), async (req, res) => {
    const { scope } = z.object({ scope: z.enum(['miennes', 'toutes']).default('miennes') }).parse(req.query);
    const account = req.account!;
    if (scope === 'toutes' && account.role !== 'admin_rh') throw new HttpError(403, 'Accès non autorisé.');
    const { rows } = await pool.query(
      `SELECT r.id, r.employee_id AS "employeeId", e.first_name || ' ' || e.last_name AS employee,
              e.manager_id AS "managerId", r.type, r.note, r.status, r.decision_comment AS "decisionComment",
              d.first_name || ' ' || d.last_name AS "decidedBy", r.document->>'reference' AS reference,
              to_char(r.created_at, 'YYYY-MM-DD') AS "createdOn"
         FROM admin_requests r JOIN employees e ON e.id = r.employee_id
         LEFT JOIN employees d ON d.id = r.decided_by
        WHERE $2 OR r.employee_id = $1
        ORDER BY (r.status = 'en_attente') DESC, r.created_at DESC LIMIT 300`,
      [account.id, scope === 'toutes'],
    );
    res.json(rows.map(({ managerId, ...request }) => ({
      ...request,
      canDecide: account.role === 'admin_rh' && request.status === 'en_attente'
        && canDecide(account, { id: request.employeeId, managerId }),
    })));
  });

  router.post('/', requireAuth(pool), async (req, res) => {
    const d = requestSchema.parse(req.body);
    const employeeId = d.employeeId ?? req.account!.id;
    if (employeeId !== req.account!.id && req.account!.role !== 'admin_rh') throw new HttpError(403, 'Accès non autorisé.');
    if (d.type === 'autre' && !d.note) throw new HttpError(400, 'Précisez votre demande.');
    const person = await pool.query('SELECT 1 FROM employees WHERE id = $1', [employeeId]);
    if (!person.rowCount) throw new HttpError(404, 'Employé introuvable.');
    const id = await transaction(pool, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        'INSERT INTO admin_requests (employee_id, type, note) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING id',
        [employeeId, d.type, d.note],
      );
      if (!rows[0]) throw new HttpError(409, 'Une demande du même type est déjà en attente.');
      await notifyRequest(client, 'administrative', rows[0].id, employeeId, req.account!.id, { type: d.type });
      return rows[0].id;
    });
    res.status(201).json({ id });
  });

  router.post('/:id/decision', admin, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const d = decisionSchema.parse(req.body);
    await transaction(pool, async (client) => {
      const { rows: [request] } = await client.query(
        `SELECT r.type, r.status, r.employee_id AS "employeeId", e.manager_id AS "managerId"
           FROM admin_requests r JOIN employees e ON e.id = r.employee_id WHERE r.id = $1 FOR UPDATE OF r`, [id],
      );
      if (!request) throw new HttpError(404, 'Demande introuvable.');
      if (!canDecide(req.account!, { id: request.employeeId, managerId: request.managerId })) {
        throw new HttpError(403, 'Vous ne pouvez pas traiter votre propre demande.');
      }
      if (request.status !== 'en_attente') throw new HttpError(409, 'Cette demande a déjà été traitée.');
      const document = d.decision === 'approuve' && request.type !== 'autre'
        ? await buildDocument(client, request.type, request.employeeId, req.account!) : null;
      await client.query(
        `UPDATE admin_requests SET status = $2, decision_comment = $3, decided_by = $4, decided_at = now(),
                document = $5 WHERE id = $1`,
        [id, d.decision, d.comment, req.account!.id, document && JSON.stringify(document)],
      );
      await notifyDecision(client, 'administrative', id, request.employeeId, req.account!.id, d.decision, { type: request.type });
    });
    res.status(204).end();
  });

  /** La personne retire sa demande en attente ; les RH annulent aussi un document erroné. */
  router.post('/:id/cancel', requireAuth(pool), async (req, res) => {
    const isAdmin = req.account!.role === 'admin_rh';
    const id = uuid.parse(req.params.id);
    await transaction(pool, async (client) => {
      const { rows: [request] } = await client.query(
        `UPDATE admin_requests SET status = 'annule'
          WHERE id = $1 AND (employee_id = $2 OR $3) AND (status = 'en_attente' OR ($3 AND status = 'approuve'))
          RETURNING employee_id AS "employeeId", type`,
        [id, req.account!.id, isAdmin],
      );
      if (!request) throw new HttpError(409, 'Cette demande ne peut plus être annulée.');
      await notifyDecision(client, 'administrative', id, request.employeeId, req.account!.id, 'annule', { type: request.type });
    });
    res.status(204).end();
  });

  router.get('/:id/pdf', requireAuth(pool), async (req, res) => {
    const { rows: [row] } = await pool.query<{ document: AdminDocument }>(
      `SELECT document FROM admin_requests
        WHERE id = $1 AND (employee_id = $2 OR $3) AND status = 'approuve' AND document IS NOT NULL`,
      [uuid.parse(req.params.id), req.account!.id, req.account!.role === 'admin_rh'],
    );
    if (!row) throw new HttpError(404, 'Document introuvable.');
    const pdf = await renderDocument(row.document);
    res.attachment(`${row.document.type.replace('_', '-')}-${row.document.reference}.pdf`).type('pdf').send(pdf);
  });

  return router;
}
