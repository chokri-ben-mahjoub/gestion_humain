-- Une seule ligne : signataire et modèles de contrat modifiés. Un type absent garde le modèle d'origine.
CREATE TABLE contract_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  data jsonb NOT NULL
);
