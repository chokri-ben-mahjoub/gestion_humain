-- Pages fermées à un rôle. Sans ligne, la page est ouverte ; l'administrateur RH garde toujours tout.
CREATE TABLE closed_pages (
  role user_role NOT NULL CHECK (role <> 'admin_rh'),
  page text NOT NULL,
  PRIMARY KEY (role, page)
);
