import { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { manages, requireAuth, visible, type Account } from '../auth.js';
import { now } from '../clock.js';
import { transaction } from '../db/pool.js';
import { HttpError } from '../errors.js';
import { clearNotifications, notifyReview } from '../notify.js';
import { isoDate, optionalDate, uuid } from '../validation.js';

const longText = z.string().trim().max(3000, 'Texte trop long.').nullish().transform((v) => v || null);
const createSchema = z.object({
  employeeId: uuid,
  kind: z.enum(['annuel', 'essai', 'suivi'], 'Type invalide.'),
  day: isoDate,
});
const reviewSchema = z.object({
  day: isoDate,
  strengths: longText,
  improvements: longText,
  summary: longText,
  rating: z.coerce.number().int().min(0).max(5).nullish().transform((v) => v || null),
  /** Fige l'évaluation et la montre à la personne. */
  share: z.boolean().default(false),
});
const objectiveSchema = z.object({
  title: z.string().trim().min(3, 'Objectif trop court.').max(300),
  dueOn: optionalDate,
  status: z.enum(['en_cours', 'atteint', 'partiel', 'non_atteint'], 'Statut invalide.').default('en_cours'),
});

interface Person { id: string; managerId: string | null; name: string }

/** Évaluer quelqu'un : son responsable ou les RH, jamais soi-même. */
const canReview = (account: Account, person: Person) => person.id !== account.id && manages(account, person);

export function reviewsRouter(pool: pg.Pool): Router {
  const router = Router();
  const lead = requireAuth(pool, 'admin_rh', 'manager');

  async function findPerson(id: string): Promise<Person | undefined> {
    const { rows } = await pool.query<Person>(
      `SELECT id, manager_id AS "managerId", first_name || ' ' || last_name AS name FROM employees WHERE id = $1`, [id],
    );
    return rows[0];
  }
  async function personToReview(account: Account, id: string): Promise<Person> {
    const person = await findPerson(id);
    if (!person || !canReview(account, person)) throw new HttpError(404, 'Employé introuvable.');
    return person;
  }
  /** Personne concernée par une évaluation ou un objectif que ce compte peut modifier. */
  async function ownerOf(account: Account, table: 'reviews' | 'objectives', id: string): Promise<Person> {
    const { rows } = await pool.query(`SELECT employee_id FROM ${table} WHERE id = $1`, [id]);
    const person = rows[0] && await findPerson(rows[0].employee_id);
    if (!person || !canReview(account, person)) {
      throw new HttpError(404, table === 'reviews' ? 'Évaluation introuvable.' : 'Objectif introuvable.');
    }
    return person;
  }

  /** Les personnes que je peux évaluer, avec leur dernière évaluation. */
  router.get('/people', lead, async (req, res) => {
    const { rows } = await pool.query(
      `SELECT e.id, e.first_name || ' ' || e.last_name AS name, e.job_title AS "jobTitle",
              r.kind, r.day, r.status, r.rating,
              (SELECT count(*)::int FROM objectives o WHERE o.employee_id = e.id AND o.status = 'en_cours') AS objectives
         FROM employees e
         LEFT JOIN LATERAL (SELECT * FROM reviews WHERE employee_id = e.id
                             ORDER BY (status <> 'terminee') DESC, day DESC, created_at DESC LIMIT 1) r ON true
        WHERE ${visible(req.account!, 1)} AND e.id <> $1 AND e.is_active
        ORDER BY e.last_name, e.first_name`,
      [req.account!.id],
    );
    res.json(rows);
  });

  /** Historique et objectifs d'une personne : pour elle, son responsable et les RH. */
  router.get('/employee/:id', requireAuth(pool), async (req, res) => {
    const id = uuid.parse(req.params.id);
    const account = req.account!;
    const mine = id === account.id;
    if (!mine) await personToReview(account, id);
    const [reviews, objectives] = await Promise.all([
      pool.query(
        `SELECT r.id, r.kind, r.day, r.status, r.self_review AS "selfReview", r.strengths, r.improvements, r.summary,
                r.rating, r.employee_comment AS "employeeComment", r.completed_on AS "completedOn",
                w.first_name || ' ' || w.last_name AS reviewer
           FROM reviews r LEFT JOIN employees w ON w.id = r.reviewer_id
          WHERE r.employee_id = $1 ORDER BY (r.status <> 'terminee') DESC, r.day DESC, r.created_at DESC`, [id],
      ),
      pool.query(
        `SELECT id, title, due_on AS "dueOn", status FROM objectives
          WHERE employee_id = $1 ORDER BY (status = 'en_cours') DESC, due_on NULLS LAST, created_at DESC`, [id],
      ),
    ]);
    res.json({
      canReview: !mine,
      // Tant qu'elle n'est pas partagée, la personne ne voit que sa propre partie.
      reviews: reviews.rows.map((r) => (mine && r.status === 'preparation'
        ? { ...r, strengths: null, improvements: null, summary: null, rating: null } : r)),
      objectives: objectives.rows,
    });
  });

  router.post('/', lead, async (req, res) => {
    const d = createSchema.parse(req.body);
    const person = await personToReview(req.account!, d.employeeId);
    const id = await transaction(pool, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO reviews (employee_id, reviewer_id, kind, day) VALUES ($1, $2, $3, $4)
         ON CONFLICT DO NOTHING RETURNING id`,
        [person.id, req.account!.id, d.kind, d.day],
      );
      if (!rows[0]) throw new HttpError(409, 'Une évaluation est déjà ouverte pour cette personne.');
      await notifyReview(client, rows[0].id, person.id, 'ouverte', person.name);
      return rows[0].id;
    });
    res.status(201).json({ id });
  });

  /** Partie de l'évaluateur, modifiable jusqu'au partage. */
  router.put('/:id', lead, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const d = reviewSchema.parse(req.body);
    const person = await ownerOf(req.account!, 'reviews', id);
    if (d.share && (!d.rating || !d.summary)) {
      throw new HttpError(400, 'Donnez une appréciation et un avis général avant de partager.');
    }
    await transaction(pool, async (client) => {
      const { rowCount } = await client.query(
        `UPDATE reviews SET day = $2, strengths = $3, improvements = $4, summary = $5, rating = $6, reviewer_id = $7,
                status = CASE WHEN $8 THEN 'partagee' ELSE status END
          WHERE id = $1 AND status = 'preparation'`,
        [id, d.day, d.strengths, d.improvements, d.summary, d.rating, req.account!.id, d.share],
      );
      if (!rowCount) throw new HttpError(409, 'Cette évaluation est déjà partagée.');
      if (d.share) await notifyReview(client, id, person.id, 'partagee', person.name);
    });
    res.status(204).end();
  });

  /** Reprend une évaluation partagée que la personne n'a pas encore confirmée. */
  router.post('/:id/reopen', lead, async (req, res) => {
    const id = uuid.parse(req.params.id);
    await ownerOf(req.account!, 'reviews', id);
    await transaction(pool, async (client) => {
      const { rowCount } = await client.query(
        `UPDATE reviews SET status = 'preparation' WHERE id = $1 AND status = 'partagee'`, [id],
      );
      if (!rowCount) throw new HttpError(409, 'Cette évaluation ne peut plus être modifiée.');
      await clearNotifications(client, `evaluation:${id}`);
    });
    res.status(204).end();
  });

  router.delete('/:id', lead, async (req, res) => {
    const id = uuid.parse(req.params.id);
    await ownerOf(req.account!, 'reviews', id);
    await transaction(pool, async (client) => {
      const { rowCount } = await client.query(`DELETE FROM reviews WHERE id = $1 AND status = 'preparation'`, [id]);
      if (!rowCount) throw new HttpError(409, 'Cette évaluation ne peut plus être modifiée.');
      await clearNotifications(client, `evaluation:${id}`);
    });
    res.status(204).end();
  });

  /** Auto-évaluation, écrite par la personne pendant la préparation. */
  router.put('/:id/self', requireAuth(pool), async (req, res) => {
    const { text } = z.object({ text: longText }).parse(req.body);
    const { rowCount } = await pool.query(
      `UPDATE reviews SET self_review = $3 WHERE id = $1 AND employee_id = $2 AND status = 'preparation'`,
      [uuid.parse(req.params.id), req.account!.id, text],
    );
    if (!rowCount) throw new HttpError(409, 'Cette évaluation ne peut plus être modifiée.');
    res.status(204).end();
  });

  /** La personne confirme avoir lu l'évaluation, qui devient définitive. */
  router.post('/:id/acknowledge', requireAuth(pool), async (req, res) => {
    const id = uuid.parse(req.params.id);
    const { comment } = z.object({ comment: longText }).parse(req.body);
    const account = req.account!;
    await transaction(pool, async (client) => {
      const { rows } = await client.query(
        `UPDATE reviews SET status = 'terminee', employee_comment = $3, completed_on = $4
          WHERE id = $1 AND employee_id = $2 AND status = 'partagee' RETURNING reviewer_id AS "reviewerId"`,
        [id, account.id, comment, now().day],
      );
      if (!rows[0]) throw new HttpError(409, 'Cette évaluation ne peut plus être modifiée.');
      await notifyReview(client, id, rows[0].reviewerId, 'terminee', `${account.firstName} ${account.lastName}`);
    });
    res.status(204).end();
  });

  router.post('/objectives/employee/:id', lead, async (req, res) => {
    const person = await personToReview(req.account!, uuid.parse(req.params.id));
    const d = objectiveSchema.parse(req.body);
    const { rows } = await pool.query(
      'INSERT INTO objectives (employee_id, title, due_on, status) VALUES ($1, $2, $3, $4) RETURNING id',
      [person.id, d.title, d.dueOn, d.status],
    );
    res.status(201).json({ id: rows[0].id });
  });

  router.put('/objectives/:id', lead, async (req, res) => {
    const id = uuid.parse(req.params.id);
    await ownerOf(req.account!, 'objectives', id);
    const { status } = objectiveSchema.pick({ status: true }).parse(req.body);
    await pool.query('UPDATE objectives SET status = $2 WHERE id = $1', [id, status]);
    res.status(204).end();
  });

  router.delete('/objectives/:id', lead, async (req, res) => {
    const id = uuid.parse(req.params.id);
    await ownerOf(req.account!, 'objectives', id);
    await pool.query('DELETE FROM objectives WHERE id = $1', [id]);
    res.status(204).end();
  });

  return router;
}
