# Architecture — application de gestion des ressources humaines

```
React (Vite, Tailwind) ──HTTPS/JSON──▶ API Express ──SQL──▶ PostgreSQL
        Vercel                            Render               Neon
```

## Base de données

```mermaid
erDiagram
  departments ||--o{ employees : "regroupe"
  employees |o--o{ employees : "responsable de"
  employees ||--o{ leave_requests : "demande"
  employees ||--o{ attendance : "pointe"
  employees ||--o{ refresh_tokens : "session"
```

| Table | Contenu principal |
|---|---|
| `departments` | nom du service |
| `employees` | matricule, identité, poste, service, responsable, rôle, contrat, solde annuel, salaire, photo, informations personnelles, mot de passe haché |
| `documents` | fichiers joints à une fiche (RH et la personne seulement) |
| `leave_requests` | type, dates, jours ouvrés, motif, statut, décideur et commentaire |
| `attendance` | une ligne par personne et par jour : statut, arrivée, départ, note |
| `refresh_tokens` | empreintes des sessions |

Schéma complet : [`db/migrations/001_init.sql`](../db/migrations/001_init.sql).

## Écrans

| Écran | Administrateur RH | Manager | Employé |
|---|:-:|:-:|:-:|
| Tableau de bord | toute l'entreprise | son équipe | son solde et son pointage |
| Employés | ajouter, modifier, rechercher | consulter son équipe | — |
| Congés | tout voir et valider | valider son équipe | demander, annuler |
| Planning des absences | tous | son équipe | — |
| Présences | saisir pour tous | saisir pour son équipe | pointer, consulter |
| Mon compte | oui | oui | oui |

## Règles

- Les droits sont vérifiés par l'API à chaque requête. L'interface ne fait que masquer.
- « Équipe » = les personnes dont le manager est le responsable direct.
- Personne ne valide sa propre demande, sauf un administrateur RH sans responsable.
- Les congés se comptent en jours ouvrés (lundi à vendredi).
- Deux demandes d'une même personne ne peuvent pas se chevaucher (contrainte en base).
- Les comptes sont créés par l'administrateur RH avec un mot de passe provisoire, à changer à la première connexion. Aucun e-mail n'est nécessaire.
