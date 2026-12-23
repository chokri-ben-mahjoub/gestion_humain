import type pg from 'pg';

type Action = 'creation' | 'modification' | 'mot_de_passe' | 'acces';

/** À appeler dans la transaction de l'action : l'une ne s'enregistre pas sans l'autre. */
export async function record(
  client: pg.PoolClient, actorId: string, action: Action, targetId: string | null, data: object = {},
): Promise<void> {
  await client.query(
    'INSERT INTO action_log (actor_id, action, target_id, data) VALUES ($1, $2, $3, $4)',
    [actorId, action, targetId, JSON.stringify(data)],
  );
}

/** Champs dont l'historique garde l'ancienne et la nouvelle valeur. Les autres (salaire, CIN…) sont seulement nommés. */
const SHOWN = ['firstName', 'lastName', 'email', 'role', 'isActive'];

type Snapshot = Record<string, unknown>;

/** État d'une fiche avant ou après modification ; la ligne reste verrouillée jusqu'à la fin de la transaction. */
export async function snapshot(client: pg.PoolClient, id: string): Promise<Snapshot | undefined> {
  const { rows } = await client.query<Snapshot>(
    `SELECT first_name AS "firstName", last_name AS "lastName", email, role, is_active AS "isActive", phone,
            job_title AS "jobTitle", department_id AS department, manager_id AS manager, hire_date AS "hireDate",
            annual_leave_days AS "annualLeaveDays", salary, clock_id AS "clockId",
            jsonb_build_array(birth_date, address, national_id, social_security, marital_status, children,
                              emergency_name, emergency_phone)::text AS personal
       FROM employees WHERE id = $1 FOR UPDATE`,
    [id],
  );
  return rows[0];
}

/** Enregistre ce qui a changé depuis `before` ; rien si la fiche est restée la même. */
export async function recordChanges(client: pg.PoolClient, actorId: string, id: string, before: Snapshot): Promise<void> {
  const after = (await snapshot(client, id))!;
  const changes = Object.keys(before).filter((key) => before[key] !== after[key])
    .map((key) => [key, SHOWN.includes(key) ? [before[key], after[key]] : null]);
  if (changes.length) await record(client, actorId, 'modification', id, { changes: Object.fromEntries(changes) });
}
