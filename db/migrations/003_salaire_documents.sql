ALTER TABLE employees ADD COLUMN salary numeric(12, 3) CHECK (salary >= 0);

CREATE TABLE documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  name text NOT NULL,
  mime text NOT NULL,
  content bytea NOT NULL,
  uploaded_by uuid REFERENCES employees(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX documents_employee ON documents (employee_id, created_at);
