CREATE SEQUENCE admin_request_number;

CREATE TABLE admin_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('attestation_travail', 'attestation_salaire', 'certificat_travail', 'autre')),
  note text,
  status leave_status NOT NULL DEFAULT 'en_attente',
  decided_by uuid REFERENCES employees(id) ON DELETE SET NULL,
  decided_at timestamptz,
  decision_comment text,
  -- Contenu figé du document à l'approbation : le PDF ne change plus ensuite.
  document jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX admin_requests_employee ON admin_requests (employee_id);
-- Une seule demande en attente par personne et par type.
CREATE UNIQUE INDEX admin_requests_pending ON admin_requests (employee_id, type) WHERE status = 'en_attente';
