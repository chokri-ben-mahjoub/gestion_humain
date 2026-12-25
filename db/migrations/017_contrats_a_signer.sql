-- Ce qui figure sur le contrat à signer. Vide : pris sur la fiche de la personne, ou laissé à remplir à la main.
ALTER TABLE contracts
  -- Motif du CDD : la loi n° 2025-9 n'en admet que trois.
  ADD COLUMN reason text CHECK (reason IN ('surcroit', 'remplacement', 'saisonnier')),
  ADD COLUMN reason_detail text,
  ADD COLUMN job_title text,
  ADD COLUMN salary numeric(12, 3) CHECK (salary >= 0),
  ADD COLUMN workplace text,
  ADD COLUMN weekly_hours numeric(4, 1) CHECK (weekly_hours > 0 AND weekly_hours <= 48),
  ADD COLUMN clauses text;
