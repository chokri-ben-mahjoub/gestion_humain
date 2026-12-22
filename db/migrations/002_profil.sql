CREATE TYPE marital_status AS ENUM ('celibataire', 'marie', 'divorce', 'veuf');

ALTER TABLE employees
  ADD COLUMN birth_date date,
  ADD COLUMN address text,
  ADD COLUMN national_id text,
  ADD COLUMN social_security text,
  ADD COLUMN marital_status marital_status,
  ADD COLUMN children integer NOT NULL DEFAULT 0 CHECK (children BETWEEN 0 AND 30),
  ADD COLUMN emergency_name text,
  ADD COLUMN emergency_phone text,
  -- Image réduite par le navigateur, au format « data:image/… ».
  ADD COLUMN photo text;
