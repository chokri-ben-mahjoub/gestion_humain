# Équipage — gestion des ressources humaines

Employés, congés avec validation, présences avec ou sans pointeuse, paie avec fiches PDF et tableau de bord. Trois rôles : Administrateur RH, Manager, Employé.

Base de données, écrans et droits : [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Démarrage local

Prérequis : Node.js 22 ou plus, Docker Desktop.

1. Copier `.env.example` vers `.env` et remplir les valeurs.
2. `docker compose up -d --wait`
3. `cd server`, puis `npm install`, `npm run migrate`, `npm run dev`
4. Dans un second terminal : `cd client`, puis `npm install`, `npm run dev`
5. Ouvrir http://localhost:5175

Données de démonstration (base vide, en local seulement) : ajouter `DEMO_PASSWORD` dans `.env`, puis `npm run seed-demo` dans `server`.

## Tests

`cd server` puis `npm test`. La base `rh_test` est recréée à chaque exécution.

## Pointeuse

À configurer dans l'application : Présences, onglet « Pointeuse ». Pointeuse ZKTeco connectée, programme sur un PC du bureau, import Excel/CSV ou aucune pointeuse : voir [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#pointeuse).

## Production

| Partie | Hébergeur | Réglages |
|---|---|---|
| Base | Neon | chaîne de connexion dans `.env.cloud` (non versionné) |
| API | Render (`render.yaml`) | `DATABASE_URL`, `JWT_SECRET` |
| Interface | Vercel (dossier `client`) | adresse de l'API dans `client/vercel.json` |

Chaque fusion dans `main` déploie l'API et l'interface. La vérification GitHub (`.github/workflows/verification.yml`) lance les tests et les constructions sur chaque pull request. Elle doit réussir pour fusionner : la branche `main` est protégée.

Après un déploiement, l'application déjà ouverte propose de se mettre à jour (`client/src/components/MiseAJour.tsx`).

Les prévisualisations Vercel utilisent l'API et la base de production.

Les migrations s'appliquent au démarrage de l'API. Premier administrateur : `node scripts/create-admin-cloud.mjs`.

L'offre gratuite de Render met l'API en veille après un moment sans visite : le premier accès peut prendre environ une minute.
