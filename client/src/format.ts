import type { AdminRequest, AttendanceStatus, Contract, Deadline, Departure, Expense, LeaveStatus, LeaveType, Objective, Page, Review, Role } from './api';
import { serverDay } from './api';
import { locale, t } from './i18n';

export const roles: Record<Role, string> = { admin_rh: t('Administrateur RH'), manager: t('Manager'), employe: t('Employé') };
export const pageNames: Record<Page, string> = {
  employes: t('Employés'), conges: t('Congés'), planning: t('Planning'), presences: t('Présences'),
  paie: t('Paie'), demandes: t('Demandes'), evaluations: t('Évaluations'),
};
export const contracts = { cdi: t('CDI'), cdd: t('CDD'), stage: t('Stage'), freelance: t('Freelance') } as const;
export const contractReasons: Record<NonNullable<Contract['reason']>, string> = {
  surcroit: t('Surcroît temporaire d’activité'), remplacement: t('Remplacement d’un salarié absent'),
  saisonnier: t('Travail saisonnier ou temporaire par nature'),
};
export const departureReasons: Record<Departure['reason'], string> = {
  demission: t('Démission'), licenciement: t('Licenciement'), fin_contrat: t('Fin de contrat'),
  fin_essai: t('Fin de période d’essai'), retraite: t('Retraite'), autre: t('Autre motif'),
};
export const deadlineKinds: Record<Deadline['kind'], string> = {
  depart: t('Départ de l’entreprise'), fin: t('Fin de contrat'), essai: t('Fin de période d’essai'), fin_manquante: t('Date de fin à saisir'),
};
export const loanKinds = { avance: t('Avance sur salaire'), pret: t('Prêt') } as const;
export const expenseCategories: Record<Expense['category'], string> = {
  transport: t('Transport'), repas: t('Repas'), hebergement: t('Hébergement'), fournitures: t('Fournitures'), autre: t('Autre dépense'),
};
export const reviewKinds: Record<Review['kind'], string> = {
  annuel: t('Entretien annuel'), essai: t('Fin de période d’essai'), suivi: t('Point de suivi'),
};
export const reviewStatuses: Record<Review['status'], string> = {
  preparation: t('En préparation'), partagee: t('À confirmer'), terminee: t('Évaluation terminée'),
};
export const ratings: Record<number, string> = {
  1: t('Insuffisant'), 2: t('À améliorer'), 3: t('Conforme aux attentes'), 4: t('Très bien'), 5: t('Remarquable'),
};
export const objectiveStatuses: Record<Objective['status'], string> = {
  en_cours: t('En cours'), atteint: t('Atteint'), partiel: t('Partiellement atteint'), non_atteint: t('Non atteint'),
};
export const requestTypes: Record<AdminRequest['type'], string> = {
  attestation_travail: t('Attestation de travail'), attestation_salaire: t('Attestation de salaire'),
  certificat_travail: t('Certificat de travail'), autre: t('Autre demande'),
};
export const maritalStatuses = { celibataire: t('Célibataire'), marie: t('Marié(e)'), divorce: t('Divorcé(e)'), veuf: t('Veuf / veuve') } as const;
export const money = (value: number) =>
  new Intl.NumberFormat(locale === 'fr-FR' ? 'fr-TN' : locale, { style: 'currency', currency: 'TND' }).format(value);
export const leaveTypes: Record<LeaveType, string> = {
  conge_paye: t('Congé payé'), maladie: t('Maladie'), sans_solde: t('Sans solde'), exceptionnel: t('Exceptionnel'),
};
export const leaveStatuses: Record<LeaveStatus, string> = {
  en_attente: t('En attente'), approuve: t('Approuvé'), refuse: t('Refusé'), annule: t('Annulé'),
};
export const attendanceStatuses: Record<AttendanceStatus, string> = {
  present: t('Présent'), retard: t('Retard'), teletravail: t('Télétravail'), absent: t('Absent'),
};

/** Durée en minutes : « 7 h 45 ». */
export const duration = (minutes: number) => t('{h} h {m}', { h: Math.floor(minutes / 60), m: String(minutes % 60).padStart(2, '0') });

const at = (day: string) => new Date(`${day}T00:00:00Z`);
export const format = (options: Intl.DateTimeFormatOptions) => {
  const f = new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' });
  return (day: string) => f.format(at(day));
};
export const shortDate = format({ day: 'numeric', month: 'short' });
export const fullDate = format({ day: 'numeric', month: 'long', year: 'numeric' });
export const weekDate = format({ weekday: 'long', day: 'numeric', month: 'long' });
export const monthName = (month: string) => format({ month: 'long', year: 'numeric' })(`${month}-01`);
export const period = (start: string, end: string) =>
  start === end ? fullDate(start) : `${shortDate(start)} ${t('→')} ${fullDate(end)}`;

/** Aujourd'hui selon le serveur, au format AAAA-MM-JJ. L'appareil ne sert qu'avant la première réponse. */
export const today = () => serverDay ?? new Intl.DateTimeFormat('en-CA').format(new Date());
export const shiftMonth = (month: string, by: number) => {
  const d = at(`${month}-01`);
  d.setUTCMonth(d.getUTCMonth() + by);
  return d.toISOString().slice(0, 7);
};
/** Nom court du jour, 1 = lundi … 7 = dimanche. */
export const weekName = (day: number) => format({ weekday: 'short' })(`2024-01-0${day}`);
