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
  employees ||--o{ contracts : "contrats"
  employees ||--o{ leave_requests : "demande"
  employees ||--o{ attendance : "pointe"
  employees ||--o{ refresh_tokens : "session"
  employees ||--o{ payroll_items : "primes, retenues"
  employees ||--o{ loans : "avances, prêts"
  loans ||--o{ loan_repayments : "remboursé par"
  employees ||--o{ expenses : "notes de frais"
  employees ||--o{ overtime_requests : "heures supplémentaires"
  employees ||--o{ admin_requests : "demande"
  employees ||--o{ payslips : "fiches validées"
  employees ||--o{ notifications : "reçoit"
  employees ||--o{ reviews : "évalué par"
  employees ||--o{ objectives : "objectifs"
  closed_pages
  employees ||--o{ punches : "pointages reçus"
  clock_devices |o--o{ punches : "envoie"
  employees ||--o{ shift_assignments : "horaire"
  shifts ||--o{ shift_assignments : "attribué"
  employees ||--o| settlements : "solde de tout compte"
  employees ||--o{ action_log : "historique"
```

| Table | Contenu principal |
|---|---|
| `departments` | nom du service |
| `employees` | matricule, identité, poste, service, responsable, rôle, départ, solde annuel, salaire, photo, informations personnelles, mot de passe haché |
| `contracts` | historique des contrats : type, début, fin, fin d’essai, motif du CDD, contenu du contrat à signer |
| `contract_settings` | une ligne : signataire et modèles de contrat modifiés |
| `documents` | fichiers joints à une fiche (RH et la personne seulement) |
| `leave_requests` | type, dates, jours ouvrés, motif, statut, décideur et commentaire |
| `attendance` | une ligne par personne et par jour : statut, arrivée, départ, note, origine ; heures et retard calculés |
| `punches` | pointages reçus de la pointeuse, d'un fichier ou de l'application |
| `clock_devices`, `clock_users` | pointeuses et leur connexion ; noms enregistrés dedans, pour aider à l'association |
| `shifts`, `shift_assignments` | horaires de travail, et horaire de chaque personne à partir d'une date |
| `timeclock_settings` | présence d'une pointeuse et règles de calcul |
| `refresh_tokens` | empreintes des sessions |
| `closed_pages` | pages fermées à un rôle ; sans ligne, la page est ouverte |
| `action_log` | historique des actions sur les comptes et les accès : auteur, personne, changement, date |
| `holidays` | jours fériés : date et nom |
| `payroll_settings` | taux, cotisations, barème et en-tête des fiches (une ligne) |
| `payroll_items` | primes et retenues, d’un mois ou de chaque mois |
| `loans`, `loan_repayments` | avances et prêts, et leurs remboursements (paie ou versement direct) |
| `expenses` | notes de frais : dépense, reçu joint, décision, remboursement (paie ou versement direct) |
| `overtime_requests` | heures supplémentaires déclarées : jour, durée, décision ; une seule en cours ou acceptée par jour |
| `admin_requests` | demandes administratives ; contenu figé du document une fois établi |
| `settlements` | solde de tout compte : congés à payer, préavis, indemnité de départ |
| `payslips` | copie figée de chaque fiche validée |
| `reviews` | évaluations : auto-évaluation, avis et appréciation de l'évaluateur, confirmation |
| `objectives` | objectifs d'une personne et leur résultat |
| `notifications` | ce qui est annoncé à chaque personne, lu ou non |

Schéma complet : [`db/migrations/001_init.sql`](../db/migrations/001_init.sql).

## Écrans

| Écran | Administrateur RH | Manager | Employé |
|---|:-:|:-:|:-:|
| Tableau de bord | toute l'entreprise | son équipe | son solde et son pointage |
| Employés | ajouter, modifier, rechercher | consulter son équipe | — |
| Contrats et départ | ajouter, modifier (fiche employé) | échéances de son équipe | consulter les siens |
| Congés | tout voir et valider | valider son équipe | demander, annuler |
| Soldes (onglet de Congés) | tous | son équipe | le sien |
| Jours fériés (onglet de Congés) | ajouter, retirer | consulter | consulter |
| Planning des absences | tous | son équipe | — |
| Présences | saisir pour tous | saisir pour son équipe | pointer, consulter |
| Heures du mois (onglet de Présences) | tous | son équipe | — |
| Heures sup. (onglet de Présences) | valider, saisir pour tous, dépassements relevés | valider, saisir pour son équipe, dépassements relevés | déclarer les siennes |
| Pointeuse (onglet de Présences) | appareils, numéros, horaires, import, règles | — | — |
| Paie | salaires, primes, validation, paramètres | ses fiches validées | ses fiches validées |
| Avances et prêts (onglet de Paie) | accorder, suivre | les siens | les siens |
| Notes de frais (onglet de Paie) | valider, suivre | les siennes | les siennes |
| Demandes administratives | traiter, établir les PDF | les siennes | les siennes |
| Évaluations | toutes, sauf la sienne en tant qu'évaluateur | évaluer son équipe | les siennes |
| Notifications (cloche) | demandes à traiter, échéances, réponses reçues | congés de son équipe, échéances, réponses reçues | réponses reçues |
| Utilisateurs | comptes, rôles, mots de passe, accès par rôle, historique | — | — |
| Mon compte | oui | oui | oui |

## Règles

- Les droits sont vérifiés par l'API à chaque requête. L'interface ne fait que masquer.
- Ce tableau donne les accès de départ. L'administrateur RH peut fermer des pages aux managers et aux employés (Utilisateurs, onglet « Accès par rôle ») ; l'API refuse alors les requêtes de la page (`page()` dans `server/src/auth.ts`). Les accès de l'administrateur RH ne se ferment pas.
- Une page fermée disparaît aussi du tableau de bord et des notifications. Si Congés est fermé aux managers, les demandes sont annoncées aux RH.
- L'historique note les créations, les modifications de fiche ou de compte, les mots de passe et les accès par rôle, dans la même transaction que l'action (`server/src/history.ts`). Il garde l'avant et l'après du nom, de l'e-mail, du rôle et de l'état du compte ; pour les autres champs (salaire, CIN…), seulement leur nom. Aucun mot de passe n'y figure. L'application ne permet ni de le modifier ni de l'effacer.
- « Équipe » = les personnes dont le manager est le responsable direct.
- Personne ne valide sa propre demande, sauf un administrateur RH sans responsable.
- Les congés se comptent en jours ouvrés (lundi à vendredi, hors jours fériés). Ajouter ou retirer un férié recompte les congés en attente ou approuvés.
- Solde de congés payés = droit annuel de la fiche − jours approuvés − jours en attente, par année civile, sans report d'une année à l'autre. Les autres types de congé ne le réduisent pas.
- Les fenêtres sont des panneaux latéraux (`Panel`, `client/src/components/ui.tsx`) : titre, onglets et pied fixes. Un panneau plus long qu'un écran se découpe en onglets.
- Les suppressions, refus, annulations et validations de fiche de paie demandent confirmation par `ask()` (`client/src/components/Confirmation.tsx`). L'impression du navigateur ne garde que le contenu de la page.
- Deux demandes d'une même personne ne peuvent pas se chevaucher (contrainte en base).
- Les contrats d'une personne ne se chevauchent pas (contrainte en base). Un nouveau contrat clôt la veille celui qui n'a pas de fin.
- Contrat à signer (PDF, en français, RH seulement) : modèle selon le type, modifiable dans Employés → « Modèles de contrat » (`server/src/contracts/templates.ts`), à faire relire par un juriste. Les mots entre accolades sont remplacés ; un article avec `{fin_essai}` ou `{clauses}` disparaît sans essai ou sans clause. Un modèle modifié s'applique aussi aux contrats déjà enregistrés, si leur PDF est téléchargé de nouveau. Une information absente laisse des pointillés. Depuis la loi n° 2025-9, le PDF est refusé pour un CDD sans motif ou avec période d'essai, et pour un essai de CDI de plus de six mois. Le CIVP n'est pas proposé : il s'établit sur la plateforme de l'ANETI.
- Le tableau de bord annonce les fins de contrat, d'essai et les départs 30 jours avant. Un contrat expiré n'arrête ni la paie ni l'accès : seul un départ enregistré arrête la paie, et le compte se désactive à la main.
- Les comptes sont créés par l'administrateur RH avec un mot de passe provisoire, à changer à la première connexion. Il peut le remplacer par un autre, saisi ou généré, lui aussi provisoire. Aucun e-mail n'est nécessaire.

## Pointeuse

Tout se règle dans Présences, onglet « Pointeuse ». Sans pointeuse (réglage de départ), rien ne change : pointage dans l'application et saisie à la main.

| Connexion | Quand la choisir | Route |
|---|---|---|
| Envoi par la pointeuse (ADMS / Cloud Server) | l'appareil a ce menu, Internet et HTTPS | `/iclock/*` sur l'adresse de l'API (pas celle de Vercel) |
| Programme sur un PC du bureau | l'API est sur Internet et l'appareil n'a qu'une adresse locale | `/api/clock`, avec une clé |
| Lecture directe | l'API tourne sur le même réseau, ou par VPN | port 4370, TCP ou UDP |
| Autre logiciel (API) | un logiciel sait envoyer du JSON | `/api/clock`, avec une clé |
| Fichier Excel, CSV, `attlog.dat` | appareil sans réseau, autre marque | `/api/timeclock/import` |

- L'API sur Render ne peut pas joindre une adresse du réseau local : l'interface refuse alors la lecture directe et propose le programme.
- L'application lit seulement : elle n'efface rien dans l'appareil et n'enregistre ni empreinte, ni visage, ni code. La même lecture (`server/src/timeclock/zk.ts`) sert au serveur et au programme du PC.
- Le protocole ADMS n'a pas de mot de passe : seuls les numéros de série enregistrés sont acceptés, et on peut les limiter à une adresse Internet.
- Un pointage (numéro, date et heure) n'est enregistré qu'une fois, d'où qu'il vienne. Un numéro sans employé est gardé et compte dès l'association. Le matricule est aussi reconnu.
- Changer le numéro d'une personne ne lui retire pas ses anciens pointages, sauf si on indique que l'ancien numéro était une erreur.
- Calcul (`server/src/timeclock/compute.ts`) : un pointage appartient à la journée de service dont il est le plus proche. De nuit, la sortie du matin compte pour la veille au soir.
- Retard : au-delà de la tolérance de l'horaire, compté depuis l'heure de début. Rien un jour de repos, férié ou de congé.
- Absence : jour travaillé terminé, sans pointage ni congé. Elle est retenue sur la paie. Aucune n'est marquée si personne n'a pointé ce jour-là, ni avant le premier pointage de la personne. Avec plusieurs sites, une seule pointeuse en panne n'est pas détectée : vérifier la feuille du jour.
- Une saisie à la main et un télétravail ne sont jamais remplacés ; un bouton permet de revenir au calcul.
- La paie utilise les heures calculées, pause déjà déduite. Au-delà de la journée normale des paramètres de paie, ce sont des heures supplémentaires, quel que soit l'horaire.
- Le calcul est refait à chaque réception et chaque heure pour les sept derniers jours. Les fiches validées ne changent pas.

## Solde de tout compte

- Il se prépare sur la fiche de paie du mois de départ et s'y ajoute ; la validation de la fiche le fige et donne le reçu à signer (PDF, en français), pour les RH et la personne.
- Congés non pris : jours × salaire ÷ jours payés par mois. Proposition : droit annuel au prorata des jours de l'année jusqu'au départ, moins les congés payés pris dans l'année. Les reports d'années précédentes ne sont pas connus : les ajouter.
- Préavis non effectué : payé à la personne, ou retenu sur le net en cas de démission.
- Indemnité proposée pour un CDI licencié seulement : un jour de salaire par mois de service, au plus trois mois de salaire (réglable dans les paramètres de paie). À mettre à 0 en cas de faute grave ; la convention collective peut prévoir davantage. Les RH choisissent si elle échappe aux cotisations et à l'impôt : à vérifier avec un comptable.
- Les indemnités imposables s'ajoutent une seule fois au revenu annuel, sans être multipliées par douze.
- Tout le reste dû sur les avances et prêts est retenu, sans rendre le net négatif.
- Changer la date ou le motif du départ efface le solde ; c'est refusé tant que la fiche est validée.

## Exports Excel

- Employés (selon les filtres affichés), Congés (une année), Soldes de congés (une année), Présences (un mois, avec le total par personne) et Paie du mois (RH seulement, avec les totaux). Fichiers en français, comme les PDF (`server/src/excel.ts`).
- Chaque fichier contient ce que le compte voit à l'écran : un manager n'a que son équipe, sans salaire ni données personnelles.
- La paie exportée mêle fiches validées et brouillons ; la colonne « État » les distingue.

## Notifications

- Dans l'application seulement, relues chaque minute tant que l'onglet est affiché. Aucun e-mail.
- Un congé demandé est annoncé au responsable, ou aux RH si personne d'autre ne peut le valider. Les avances, prêts, notes de frais et demandes administratives sont annoncés aux RH.
- La réponse, la fiche de paie validée et l'annulation par les RH sont annoncées à l'intéressé. Personne n'est averti de sa propre action.
- Une demande traitée ou annulée disparaît des notifications de ceux qui devaient la traiter ; une fiche dont la validation est annulée, de celles de l'employé.
- Les échéances suivent celles du tableau de bord : elles apparaissent 30 jours avant et disparaissent une fois réglées.

## Évaluations

- Le responsable direct ou les RH ouvrent l'évaluation ; personne ne s'évalue soi-même. Une seule évaluation ouverte par personne.
- En préparation, la personne écrit son auto-évaluation, lisible aussitôt par l'évaluateur et les RH. Elle ne voit la partie de l'évaluateur qu'après le partage.
- Le partage exige une appréciation (1 à 5) et un avis général, et fige les deux parties. L'évaluateur peut reprendre la rédaction tant que la personne n'a pas confirmé sa lecture ; ensuite l'évaluation est définitive.
- Les objectifs appartiennent à la personne et se suivent d'une évaluation à l'autre. Un nouveau responsable voit l'historique.

## Demandes administratives

- Attestation de travail, attestation de salaire et certificat de travail (après un départ) sont générés en PDF, en français, à l'accord des RH. Le contenu est alors figé et numéroté (`RH-année-numéro`).
- Le PDF porte le nom de la personne qui l'a établi ; la signature et le cachet s'ajoutent à la main.
- Les autres demandes reçoivent une réponse en commentaire. Un document annulé n'est plus téléchargeable.

## Paie

- Brut = salaire de base − (jours avant embauche ou après départ, absences, congé sans solde) + heures supplémentaires et de week-end + primes imposables.
- Net = brut − cotisations − IRPP − contribution de solidarité + primes non imposables − retenues.
- Heures supplémentaires : temps au-delà de la journée normale, pause déduite, d'après l'arrivée et le départ. Le week-end, tout le temps travaillé.
- Un congé approuvé autre que « sans solde » est payé. Un jour ouvré sans saisie est payé et signalé.
- Un jour férié de semaine est payé sans saisie. Les heures travaillées ce jour-là s'ajoutent au salaire, avec leur coefficient (1 par défaut : journée payée double). Un férié tombant le week-end suit la règle du week-end.
- Avances et prêts : la mensualité est retenue sur le net à partir du mois choisi, sans jamais le rendre négatif. Elle est comptée comme remboursée à la validation de la fiche ; annuler la validation la rend de nouveau due. Les plafonds légaux de retenue ne sont pas contrôlés.
- Notes de frais : une note validée par les RH s'ajoute au net de la première fiche validée à partir du mois de la dépense, hors brut, cotisations et impôt, et sans servir à rembourser un prêt. Annuler la validation la rend de nouveau due. Les RH peuvent aussi la noter remboursée hors paie (seul moyen après la dernière fiche d'un départ).
- Heures supplémentaires : par défaut, la paie compte les dépassements relevés par les présences. Avec le réglage « Payer seulement les heures supplémentaires validées », elle ne compte plus que les demandes acceptées du mois, au coefficient de la semaine, du week-end ou du férié selon le jour. Une demande va au responsable (aux RH s'il n'a pas la page Présences) ; saisie par le responsable ou les RH pour quelqu'un d'autre, elle est acceptée d'office. Rien ne change plus sur un mois dont la fiche est validée.
- « Tout valider » fige d'un coup les fiches prêtes du mois, sauf celles sans salaire de base et les dernières fiches d'un départ (solde de tout compte à préparer avant).
- Dossier comptable (Excel) : livre de paie, écritures proposées et liste des fiches non incluses, d'après les seules fiches validées. Les numéros de compte sont une proposition ; les frais remboursés et les autres retenues restent « À affecter ».
- La contribution de solidarité a deux taux, choisis selon le mois payé : 0,5 % jusqu'en décembre 2026, 1 % dès janvier 2027 (loi n° 2026-22).
- L'impôt est calculé sur douze fois le mois, puis divisé par douze : pas de régularisation annuelle.
- Une fiche validée ne change plus, même si les taux ou les présences changent. Seules les fiches validées sont visibles par les employés.
- Les valeurs de départ (Tunisie, 2026) sont à vérifier avant tout usage réel, puis à chaque loi de finances.
