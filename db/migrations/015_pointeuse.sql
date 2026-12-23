-- Pointeuse : appareils, horaires, numéros des employés et pointages reçus.

-- Une seule ligne : mode choisi et règles de calcul.
CREATE TABLE timeclock_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  data jsonb NOT NULL
);

CREATE TABLE clock_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  model text NOT NULL,
  connection text NOT NULL CHECK (connection IN ('push', 'agent', 'direct', 'api', 'fichier')),
  is_active boolean NOT NULL DEFAULT true,
  -- Lecture par le réseau (direct, agent).
  host text,
  port integer NOT NULL DEFAULT 4370 CHECK (port BETWEEN 1 AND 65535),
  protocol text NOT NULL DEFAULT 'tcp' CHECK (protocol IN ('tcp', 'udp')),
  comm_key integer NOT NULL DEFAULT 0 CHECK (comm_key >= 0),
  sync_minutes integer NOT NULL DEFAULT 10 CHECK (sync_minutes BETWEEN 1 AND 1440),
  -- Envoi par l'appareil (push).
  serial text,
  allowed_ip text,
  last_ip text,
  push_stamp text,
  -- Empreinte de la clé du programme ou du logiciel qui envoie (agent, api).
  key_hash text UNIQUE,
  last_attempt_at timestamptz,
  last_seen_at timestamptz,
  last_error text,
  last_punch_at timestamp
);
CREATE UNIQUE INDEX clock_devices_serial ON clock_devices (upper(serial));

-- Une fin avant le début (ou égale) tombe le lendemain : équipe de nuit.
CREATE TABLE shifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  start_time time NOT NULL,
  end_time time NOT NULL,
  break_minutes integer NOT NULL DEFAULT 0 CHECK (break_minutes BETWEEN 0 AND 240),
  late_minutes integer NOT NULL DEFAULT 0 CHECK (late_minutes BETWEEN 0 AND 240),
  -- 1 = lundi … 7 = dimanche.
  days integer[] NOT NULL DEFAULT '{1,2,3,4,5}' CHECK (days <@ '{1,2,3,4,5,6,7}'),
  is_default boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX shifts_default ON shifts (is_default) WHERE is_default;
-- L'horaire « Journée » garde la limite de retard d'avant : 09:15.
INSERT INTO shifts (name, start_time, end_time, break_minutes, late_minutes, is_default) VALUES
  ('Journée', '09:00', '18:00', 60, 15, true),
  ('Nuit', '22:00', '06:00', 0, 15, false);

-- Horaire d'une personne à partir d'un jour, jusqu'au changement suivant. Sans ligne : l'horaire par défaut.
CREATE TABLE shift_assignments (
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  start_date date NOT NULL,
  shift_id uuid NOT NULL REFERENCES shifts(id),
  PRIMARY KEY (employee_id, start_date)
);

-- Numéro de la personne dans la pointeuse, sans zéros devant.
ALTER TABLE employees ADD COLUMN clock_id text;
CREATE UNIQUE INDEX employees_clock_id ON employees (clock_id);

-- Personnes enregistrées dans la pointeuse : aide à l'association. Ni empreinte, ni visage, ni code.
CREATE TABLE clock_users (
  pin text PRIMARY KEY,
  name text NOT NULL
);

-- Pointages reçus, à l'heure de l'entreprise. Sans employé : numéro pas encore associé.
CREATE TABLE punches (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pin text NOT NULL,
  at timestamp NOT NULL,
  employee_id uuid REFERENCES employees(id) ON DELETE CASCADE,
  device_id uuid REFERENCES clock_devices(id) ON DELETE SET NULL,
  source text NOT NULL CHECK (source IN ('pointeuse', 'fichier', 'application')),
  UNIQUE (pin, at)
);
CREATE INDEX punches_employee ON punches (employee_id, at);
CREATE INDEX punches_at ON punches (at);

-- « manuel » : jamais remplacé par le calcul. Les saisies existantes le sont donc aussi.
ALTER TABLE attendance
  ADD COLUMN source text NOT NULL DEFAULT 'manuel' CHECK (source IN ('manuel', 'application', 'pointeuse')),
  -- Calculés d'après les pointages ; vides pour une saisie à la main.
  ADD COLUMN worked_minutes integer,
  ADD COLUMN late_minutes integer,
  ADD COLUMN early_minutes integer,
  ADD COLUMN incomplete boolean NOT NULL DEFAULT false;

-- Un départ avant l'arrivée appartient au lendemain (nuit) ; l'API vérifie que l'horaire le permet.
ALTER TABLE attendance DROP CONSTRAINT attendance_check;
