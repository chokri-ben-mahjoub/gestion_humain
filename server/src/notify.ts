import type pg from 'pg';

type Db = pg.Pool | pg.PoolClient;
type About = 'conge' | 'pret' | 'administrative' | 'frais' | 'heures';

/** Demandes validées par le responsable, et la page qu'il doit avoir pour cela. */
const BY_MANAGER: Partial<Record<About, string>> = { conge: 'conges', heures: 'presences' };

/** Annonce une demande aux personnes qui peuvent la traiter, sauf à l'intéressé et à celui qui la saisit. */
export async function notifyRequest(
  db: Db, about: About, id: string, employeeId: string, actorId: string, details: object,
): Promise<void> {
  // Un congé ou des heures vont au responsable ; sans responsable en mesure de valider, et pour le reste, aux RH.
  await db.query(
    `INSERT INTO notifications (employee_id, kind, source, data)
     SELECT r.id, 'demande', $1, $2::jsonb || jsonb_build_object('employee', e.first_name || ' ' || e.last_name)
       FROM employees e
       LEFT JOIN employees m ON $5 AND m.id = e.manager_id AND m.is_active AND m.role <> 'employe'
            AND NOT EXISTS (SELECT 1 FROM closed_pages c WHERE c.role = m.role AND c.page = $6)
       JOIN employees r ON r.is_active AND r.id NOT IN (e.id, $4)
            AND CASE WHEN m.id IS NULL THEN r.role = 'admin_rh' ELSE r.id = m.id END
      WHERE e.id = $3
     ON CONFLICT DO NOTHING`,
    [`${about}:${id}`, JSON.stringify({ about, ...details }), employeeId, actorId, about in BY_MANAGER, BY_MANAGER[about] ?? ''],
  );
}

/** Retire ce qui annonçait cette demande ou cette fiche : elle est traitée ou annulée. */
export async function clearNotifications(db: Db, source: string): Promise<void> {
  await db.query('DELETE FROM notifications WHERE source = $1', [source]);
}

/** Remplace l'annonce de la demande par la réponse, envoyée à l'intéressé s'il ne l'a pas donnée lui-même. */
export async function notifyDecision(
  db: Db, about: About, id: string, employeeId: string, actorId: string,
  status: 'approuve' | 'refuse' | 'annule', details: object,
): Promise<void> {
  const source = `${about}:${id}`;
  await clearNotifications(db, source);
  if (employeeId === actorId) return;
  await db.query(
    `INSERT INTO notifications (employee_id, kind, source, data) VALUES ($1, 'decision', $2, $3) ON CONFLICT DO NOTHING`,
    [employeeId, source, JSON.stringify({ about, status, ...details })],
  );
}

export const payslipSource = (employeeId: string, month: string) => `paie:${employeeId}:${month}`;

export async function notifyPayslip(db: Db, employeeId: string, month: string): Promise<void> {
  await db.query(
    `INSERT INTO notifications (employee_id, kind, source, data) VALUES ($1, 'paie', $2, $3) ON CONFLICT DO NOTHING`,
    [employeeId, payslipSource(employeeId, month), JSON.stringify({ month })],
  );
}

/** Prévient de l'étape atteinte par une évaluation ; remplace l'annonce de l'étape précédente. */
export async function notifyReview(
  db: Db, id: string, recipientId: string | null, step: 'ouverte' | 'partagee' | 'terminee', employee: string,
): Promise<void> {
  const source = `evaluation:${id}`;
  await clearNotifications(db, source);
  if (!recipientId) return;
  await db.query(
    `INSERT INTO notifications (employee_id, kind, source, data) VALUES ($1, 'evaluation', $2, $3) ON CONFLICT DO NOTHING`,
    [recipientId, source, JSON.stringify({ step, employee })],
  );
}
