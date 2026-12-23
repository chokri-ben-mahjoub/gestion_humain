-- Historique des contrats. Sans date de fin : durée indéterminée.
CREATE TABLE contracts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  type contract_type NOT NULL,
  start_date date NOT NULL,
  end_date date,
  trial_end date,
  note text,
  CHECK (end_date >= start_date),
  CHECK (trial_end >= start_date AND (end_date IS NULL OR trial_end <= end_date)),
  CONSTRAINT contracts_no_overlap EXCLUDE USING gist (
    employee_id WITH =, daterange(start_date, end_date, '[]') WITH &&
  )
);

-- employees.contract ne sert plus qu'aux fiches sans contrat saisi.
INSERT INTO contracts (employee_id, type, start_date) SELECT id, contract, hire_date FROM employees;

ALTER TABLE employees
  -- Dernier jour travaillé.
  ADD COLUMN departure_date date CHECK (departure_date >= hire_date),
  ADD COLUMN departure_reason text
    CHECK (departure_reason IN ('demission', 'licenciement', 'fin_contrat', 'fin_essai', 'retraite', 'autre'));
