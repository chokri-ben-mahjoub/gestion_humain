import express, { Router } from 'express';
import type pg from 'pg';
import { requireAuth, type Account } from '../auth.js';
import { transaction } from '../db/pool.js';
import { HttpError } from '../errors.js';
import { uuid } from '../validation.js';

const MAX_SIZE = 2 * 1024 * 1024;
const MAX_FILES = 20;

/** Types acceptés, reconnus aux premiers octets du fichier et non au type annoncé. */
const TYPES: { extensions: string[]; mime: string; magic: number[] }[] = [
  { extensions: ['pdf'], mime: 'application/pdf', magic: [0x25, 0x50, 0x44, 0x46] },
  { extensions: ['jpg', 'jpeg'], mime: 'image/jpeg', magic: [0xff, 0xd8, 0xff] },
  { extensions: ['png'], mime: 'image/png', magic: [0x89, 0x50, 0x4e, 0x47] },
  { extensions: ['docx'], mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', magic: [0x50, 0x4b, 0x03, 0x04] },
];

/** Les documents ne concernent que les RH et la personne elle-même, jamais le manager. */
function assertAccess(account: Account, employeeId: string) {
  if (account.role !== 'admin_rh' && account.id !== employeeId) throw new HttpError(404, 'Document introuvable.');
}

function fileName(header: string | undefined): string {
  let name = '';
  try { name = decodeURIComponent(header ?? ''); } catch { /* en-tête mal formé */ }
  name = name.replace(/[\p{Cc}\/\\]/gu, '').trim();
  if (!name || name.length > 150) throw new HttpError(400, 'Nom de fichier invalide.');
  return name;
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

  router.post('/employee/:employeeId', requireAuth(pool),
    express.raw({ type: () => true, limit: MAX_SIZE }), async (req, res) => {
      const employeeId = uuid.parse(req.params.employeeId);
      assertAccess(req.account!, employeeId);
      const name = fileName(req.get('X-Nom-Fichier'));
      const content = req.body as Buffer;
      const extension = name.split('.').pop()!.toLowerCase();
      const type = TYPES.find((t) => t.extensions.includes(extension));
      if (!type || !Buffer.isBuffer(content) || !type.magic.every((byte, i) => content[i] === byte)) {
        throw new HttpError(400, 'Formats acceptés : PDF, JPEG, PNG ou Word (.docx).');
      }
      await transaction(pool, async (client) => {
        const owner = await client.query('SELECT 1 FROM employees WHERE id = $1 FOR UPDATE', [employeeId]);
        if (!owner.rowCount) throw new HttpError(404, 'Employé introuvable.');
        const { rows } = await client.query('SELECT count(*)::int AS n FROM documents WHERE employee_id = $1', [employeeId]);
        if (rows[0].n >= MAX_FILES) throw new HttpError(409, `${MAX_FILES} documents au maximum par personne.`);
        await client.query(
          'INSERT INTO documents (employee_id, name, mime, content, uploaded_by) VALUES ($1, $2, $3, $4, $5)',
          [employeeId, name, type.mime, content, req.account!.id],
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
