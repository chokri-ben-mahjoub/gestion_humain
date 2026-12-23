CREATE TABLE reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  -- La personne qui mène l'entretien.
  reviewer_id uuid REFERENCES employees(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('annuel', 'essai', 'suivi')),
  day date NOT NULL,
  -- preparation : chacun écrit sa partie ; partagee : figée et lisible par la personne ; terminee : lue par elle.
  status text NOT NULL DEFAULT 'preparation' CHECK (status IN ('preparation', 'partagee', 'terminee')),
  self_review text,
  strengths text,
  improvements text,
  summary text,
  rating integer CHECK (rating BETWEEN 1 AND 5),
  employee_comment text,
  completed_on date,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status = 'preparation' OR (rating IS NOT NULL AND summary IS NOT NULL))
);
CREATE INDEX reviews_employee ON reviews (employee_id, day DESC);
-- Une seule évaluation ouverte par personne.
CREATE UNIQUE INDEX reviews_open ON reviews (employee_id) WHERE status <> 'terminee';

CREATE TABLE objectives (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  title text NOT NULL,
  due_on date,
  status text NOT NULL DEFAULT 'en_cours' CHECK (status IN ('en_cours', 'atteint', 'partiel', 'non_atteint')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX objectives_employee ON objectives (employee_id);

ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check
  CHECK (kind IN ('demande', 'decision', 'paie', 'echeance', 'evaluation'));
