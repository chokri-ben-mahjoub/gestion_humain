CREATE TABLE expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  category text NOT NULL CHECK (category IN ('transport', 'repas', 'hebergement', 'fournitures', 'autre')),
  day date NOT NULL,
  amount numeric(12, 3) NOT NULL CHECK (amount > 0),
  note text,
  receipt_name text NOT NULL,
  receipt_mime text NOT NULL,
  receipt bytea NOT NULL,
  status leave_status NOT NULL DEFAULT 'en_attente',
  decided_by uuid REFERENCES employees(id) ON DELETE SET NULL,
  decided_at timestamptz,
  decision_comment text,
  -- Remboursée sur la fiche validée de ce mois, ou versée directement ce jour-là.
  paid_month text CHECK (paid_month ~ '^\d{4}-\d{2}$'),
  paid_on date,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (paid_month IS NULL OR paid_on IS NULL),
  CHECK (status = 'approuve' OR (paid_month IS NULL AND paid_on IS NULL))
);
CREATE INDEX expenses_employee ON expenses (employee_id);
