-- Actions sur les comptes et les accès. L'application ajoute des lignes, sans jamais les modifier ni les effacer.
CREATE TABLE action_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id uuid REFERENCES employees(id) ON DELETE SET NULL,
  -- La personne concernée ; vide pour les accès par rôle.
  target_id uuid REFERENCES employees(id) ON DELETE SET NULL,
  action text NOT NULL CHECK (action IN ('creation', 'modification', 'mot_de_passe', 'acces')),
  data jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
