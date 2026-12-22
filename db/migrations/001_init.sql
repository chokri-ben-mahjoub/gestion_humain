CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TYPE user_role AS ENUM ('admin_rh', 'manager', 'employe');
CREATE TYPE contract_type AS ENUM ('cdi', 'cdd', 'stage', 'freelance');
CREATE TYPE leave_type AS ENUM ('conge_paye', 'maladie', 'sans_solde', 'exceptionnel');
CREATE TYPE leave_status AS ENUM ('en_attente', 'approuve', 'refuse', 'annule');
CREATE TYPE attendance_status AS ENUM ('present', 'retard', 'teletravail', 'absent');

CREATE TABLE departments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL
);
CREATE UNIQUE INDEX departments_name ON departments (lower(name));

CREATE SEQUENCE employee_number;

CREATE TABLE employees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  matricule text NOT NULL UNIQUE DEFAULT 'EMP-' || lpad(nextval('employee_number')::text, 4, '0'),
  first_name text NOT NULL,
  last_name text NOT NULL,
  email text NOT NULL,
  phone text,
  job_title text NOT NULL,
  department_id uuid REFERENCES departments(id) ON DELETE SET NULL,
  manager_id uuid REFERENCES employees(id) ON DELETE SET NULL CHECK (manager_id <> id),
  role user_role NOT NULL DEFAULT 'employe',
  contract contract_type NOT NULL DEFAULT 'cdi',
  hire_date date NOT NULL,
  annual_leave_days integer NOT NULL DEFAULT 24 CHECK (annual_leave_days BETWEEN 0 AND 60),
  is_active boolean NOT NULL DEFAULT true,
  password_hash text NOT NULL,
  password_version integer NOT NULL DEFAULT 0,
  must_change_password boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX employees_email ON employees (lower(email));
CREATE INDEX employees_manager ON employees (manager_id);

CREATE TABLE refresh_tokens (
  token_hash text PRIMARY KEY,
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

CREATE TABLE leave_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  type leave_type NOT NULL,
  start_date date NOT NULL,
  end_date date NOT NULL,
  days integer NOT NULL CHECK (days > 0),
  reason text,
  status leave_status NOT NULL DEFAULT 'en_attente',
  decided_by uuid REFERENCES employees(id) ON DELETE SET NULL,
  decided_at timestamptz,
  decision_comment text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date),
  CONSTRAINT leave_no_overlap EXCLUDE USING gist (
    employee_id WITH =, daterange(start_date, end_date, '[]') WITH &&
  ) WHERE (status IN ('en_attente', 'approuve'))
);
CREATE INDEX leave_employee ON leave_requests (employee_id, start_date);

CREATE TABLE attendance (
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  day date NOT NULL,
  status attendance_status NOT NULL,
  check_in time,
  check_out time,
  note text,
  PRIMARY KEY (employee_id, day),
  CHECK (check_out IS NULL OR check_in IS NULL OR check_out >= check_in)
);
CREATE INDEX attendance_day ON attendance (day);
