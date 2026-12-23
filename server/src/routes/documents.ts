import { Router } from 'express';
import type pg from 'pg';
import { requireAuth, type Account } from '../auth.js';
import { transaction } from '../db/pool.js';
import { HttpError } from '../errors.js';
import { fileBody, receivedFile } from '../files.js';
import { uuid } from '../validation.js';

const MAX_FILES = 20;

/** Les documents ne concernent que les RH et la personne elle-même, jamais le manager. */
function assertAccess(account: Account, employeeId: string) {
  if (account.role !== 'admin_rh' && account.id !== employeeId) throw new HttpError(404, 'Document introuvable.');
}

export function documentsRouter(pool: pg.Pool): Router {
  const router = Router();

  router.get('/employee/:employeeId', requireAuth(pool), async (req, res) => {
    const employeeId = uuid.parse(req.params.employeeId);
    assertAccess(req.account!, employeeId);
    const { rows } = await pool.query(
      `SELECT id, name, octet_length(content) AS size, created_at AS "createdAt",
              ($3::boolean OR uploaded_by = $2) AS "canDelete"
         FROM documents WHERE employee_id = $1 ORDER BY created_at DESC`,
      [employeeId, req.account!.id, req.account!.role === 'admin_rh'],
    );
    res.json(rows);
  });

  router.post('/employee/:employeeId', requireAuth(pool), fileBody, async (req, res) => {
    const employeeId = uuid.parse(req.params.employeeId);
    assertAccess(req.account!, employeeId);
    const file = receivedFile(req);
    if (!file) throw new HttpError(400, 'Formats acceptés : PDF, JPEG, PNG ou Word (.docx).');
    await transaction(pool, async (client) => {
      const owner = await client.query('SELECT 1 FROM employees WHERE id = $1 FOR UPDATE', [employeeId]);
      if (!owner.rowCount) throw new HttpError(404, 'Employé introuvable.');
      const { rows } = await client.query('SELECT count(*)::int AS n FROM documents WHERE employee_id = $1', [employeeId]);
      if (rows[0].n >= MAX_FILES) throw new HttpError(409, `${MAX_FILES} documents au maximum par personne.`);
      await client.query(
        'INSERT INTO documents (employee_id, name, mime, content, uploaded_by) VALUES ($1, $2, $3, $4, $5)',
        [employeeId, file.name, file.mime, file.content, req.account!.id],
      );
    });
    res.status(201).json({});
  });

  async function find(account: Account, id: string) {
    const { rows } = await pool.query(
      'SELECT employee_id, name, mime, content, uploaded_by FROM documents WHERE id = $1', [id],
    );
    if (!rows[0]) throw new HttpError(404, 'Document introuvable.');
    assertAccess(account, rows[0].employee_id);
    return rows[0] as { name: string; mime: string; content: Buffer; uploaded_by: string | null };
  }

  router.get('/:id', requireAuth(pool), async (req, res) => {
    const document = await find(req.account!, uuid.parse(req.params.id));
    res.attachment(document.name).type(document.mime).send(document.content);
  });

  router.delete('/:id', requireAuth(pool), async (req, res) => {
    const id = uuid.parse(req.params.id);
    const document = await find(req.account!, id);
    if (req.account!.role !== 'admin_rh' && document.uploaded_by !== req.account!.id) {
      throw new HttpError(403, 'Seul le service RH peut supprimer ce document.');
    }
    await pool.query('DELETE FROM documents WHERE id = $1', [id]);
    res.status(204).end();
  });

  return router;
}
