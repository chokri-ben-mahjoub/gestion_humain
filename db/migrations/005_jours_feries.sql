-- Un jour chômé et payé. Les fêtes à date variable sont saisies chaque année par les RH.
CREATE TABLE holidays (
  day date PRIMARY KEY,
  name text NOT NULL
);

-- Un férié ajouté après coup peut ramener une demande à zéro jour décompté.
ALTER TABLE leave_requests DROP CONSTRAINT leave_requests_days_check;
ALTER TABLE leave_requests ADD CONSTRAINT leave_requests_days_check CHECK (days >= 0);
