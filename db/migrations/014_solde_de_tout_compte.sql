-- Ce que les RH ont décidé pour le départ. S'ajoute à la fiche de paie du mois de départ, qui fige les montants.
CREATE TABLE settlements (
  employee_id uuid PRIMARY KEY REFERENCES employees(id) ON DELETE CASCADE,
  month text NOT NULL CHECK (month ~ '^\d{4}-\d{2}$'),
  reason text NOT NULL,
  leave_days numeric(5, 2) NOT NULL CHECK (leave_days >= 0),
  -- Préavis non effectué : payé par l'entreprise, ou retenu en cas de démission.
  notice_months numeric(4, 2) NOT NULL CHECK (notice_months >= 0),
  severance numeric(12, 3) NOT NULL CHECK (severance >= 0),
  severance_taxable boolean NOT NULL
);
