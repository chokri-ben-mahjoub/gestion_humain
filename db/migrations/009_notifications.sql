CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Destinataire.
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('demande', 'decision', 'paie', 'echeance')),
  -- Ce que la notification annonce : retrouvée quand la demande est traitée ou annulée.
  source text NOT NULL,
  data jsonb NOT NULL,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (employee_id, source)
);
CREATE INDEX notifications_recent ON notifications (employee_id, created_at DESC);
CREATE INDEX notifications_source ON notifications (source);
