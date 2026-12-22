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
  employees ||--o{ payroll_items : "primes, retenues"
  employees ||--o{ payslips : "fiches validées"
```

| Table | Contenu principal |
|---|---|
| `departments` | nom du service |
| `employees` | matricule, identité, poste, service, responsable, rôle, contrat, solde annuel, salaire, photo, informations personnelles, mot de passe haché |
| `documents` | fichiers joints à une fiche (RH et la personne seulement) |
| `leave_requests` | type, dates, jours ouvrés, motif, statut, décideur et commentaire |
| `attendance` | une ligne par personne et par jour : statut, arrivée, départ, note |
| `refresh_tokens` | empreintes des sessions |
| `payroll_settings` | taux, cotisations, barème et en-tête des fiches (une ligne) |
| `payroll_items` | primes et retenues, d’un mois ou de chaque mois |
| `payslips` | copie figée de chaque fiche validée |

Schéma complet : [`db/migrations/001_init.sql`](../db/migrations/001_init.sql).

## Écrans

| Écran | Administrateur RH | Manager | Employé |
|---|:-:|:-:|:-:|
| Tableau de bord | toute l'entreprise | son équipe | son solde et son pointage |
| Employés | ajouter, modifier, rechercher | consulter son équipe | — |
| Congés | tout voir et valider | valider son équipe | demander, annuler |
| Planning des absences | tous | son équipe | — |
| Présences | saisir pour tous | saisir pour son équipe | pointer, consulter |
| Paie | salaires, primes, validation, paramètres | ses fiches validées | ses fiches validées |
| Mon compte | oui | oui | oui |

## Règles

- Les droits sont vérifiés par l'API à chaque requête. L'interface ne fait que masquer.
- « Équipe » = les personnes dont le manager est le responsable direct.
- Personne ne valide sa propre demande, sauf un administrateur RH sans responsable.
- Les congés se comptent en jours ouvrés (lundi à vendredi).
- Deux demandes d'une même personne ne peuvent pas se chevaucher (contrainte en base).
- Les comptes sont créés par l'administrateur RH avec un mot de passe provisoire, à changer à la première connexion. Aucun e-mail n'est nécessaire.

## Paie

- Brut = salaire de base − (jours avant embauche, absences, congé sans solde) + heures supplémentaires et de week-end + primes imposables.
- Net = brut − cotisations − IRPP − contribution de solidarité + primes non imposables − retenues.
- Heures supplémentaires : temps au-delà de la journée normale, pause déduite, d'après l'arrivée et le départ. Le week-end, tout le temps travaillé.
- Un congé approuvé autre que « sans solde » est payé. Un jour ouvré sans saisie est payé et signalé. Les jours fériés ne sont pas gérés.
- L'impôt est calculé sur douze fois le mois, puis divisé par douze : pas de régularisation annuelle.
- Une fiche validée ne change plus, même si les taux ou les présences changent. Seules les fiches validées sont visibles par les employés.
- Les valeurs de départ (Tunisie, 2026) sont à vérifier avant tout usage réel, puis à chaque loi de finances.
