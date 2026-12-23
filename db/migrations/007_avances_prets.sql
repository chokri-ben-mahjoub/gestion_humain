CREATE TABLE loans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('avance', 'pret')),
  amount numeric(12, 3) NOT NULL CHECK (amount > 0),
  reason text,
  status leave_status NOT NULL DEFAULT 'en_attente',
  -- Fixés par les RH à l'approbation : retenue mensuelle et premier mois retenu.
  installment numeric(12, 3) CHECK (installment > 0),
  first_month text CHECK (first_month ~ '^\d{4}-\d{2}$'),
  decided_by uuid REFERENCES employees(id) ON DELETE SET NULL,
  decided_at timestamptz,
  decision_comment text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'approuve' OR (installment IS NOT NULL AND first_month IS NOT NULL))
);
CREATE INDEX loans_employee ON loans (employee_id);
-- Une seule demande en attente par personne.
CREATE UNIQUE INDEX loans_pending ON loans (employee_id) WHERE status = 'en_attente';

-- Avec un mois : retenu sur la fiche validée de ce mois. Sans mois : versé directement par la personne.
CREATE TABLE loan_repayments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_id uuid NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
  month text CHECK (month ~ '^\d{4}-\d{2}$'),
  amount numeric(12, 3) NOT NULL CHECK (amount > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (loan_id, month)
);
