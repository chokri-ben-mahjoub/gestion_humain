-- Heures supplémentaires déclarées par la personne ou saisies par son responsable, puis validées.
-- Payées avec la fiche du mois de `day` quand la paie est réglée sur « heures validées seulement ».
CREATE TABLE overtime_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  day date NOT NULL,
  minutes integer NOT NULL CHECK (minutes BETWEEN 1 AND 960),
  reason text,
  status leave_status NOT NULL DEFAULT 'en_attente',
  decided_by uuid REFERENCES employees(id) ON DELETE SET NULL,
  decided_at timestamptz,
  decision_comment text,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Une seule demande en cours ou acceptée par personne et par jour.
CREATE UNIQUE INDEX overtime_one_per_day ON overtime_requests (employee_id, day) WHERE status IN ('en_attente', 'approuve');
CREATE INDEX overtime_day ON overtime_requests (day);
