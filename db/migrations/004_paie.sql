-- Le salaire de base est la colonne employees.salary (migration 003_salaire_documents).

-- Une seule ligne : taux, cotisations, barème et en-tête des fiches.
CREATE TABLE payroll_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  data jsonb NOT NULL
);

-- Primes et retenues. Sans mois : appliquée chaque mois.
CREATE TABLE payroll_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  month text CHECK (month ~ '^\d{4}-\d{2}$'),
  kind text NOT NULL CHECK (kind IN ('prime', 'retenue')),
  label text NOT NULL,
  amount numeric(12, 3) NOT NULL CHECK (amount > 0),
  taxable boolean NOT NULL DEFAULT true
);
CREATE INDEX payroll_items_employee ON payroll_items (employee_id, month);

-- Fiche validée : copie figée, insensible aux changements de taux ou de présences.
CREATE TABLE payslips (
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  month text NOT NULL CHECK (month ~ '^\d{4}-\d{2}$'),
  data jsonb NOT NULL,
  validated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (employee_id, month)
);
