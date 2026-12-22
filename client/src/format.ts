import type { AttendanceStatus, LeaveStatus, LeaveType, Role } from './api';

export const roles: Record<Role, string> = { admin_rh: 'Administrateur RH', manager: 'Manager', employe: 'Employé' };
export const contracts = { cdi: 'CDI', cdd: 'CDD', stage: 'Stage', freelance: 'Freelance' } as const;
export const maritalStatuses = { celibataire: 'Célibataire', marie: 'Marié(e)', divorce: 'Divorcé(e)', veuf: 'Veuf / veuve' } as const;
export const money = (value: number) =>
  new Intl.NumberFormat('fr-TN', { style: 'currency', currency: 'TND' }).format(value);
export const leaveTypes: Record<LeaveType, string> = {
  conge_paye: 'Congé payé', maladie: 'Maladie', sans_solde: 'Sans solde', exceptionnel: 'Exceptionnel',
};
export const leaveStatuses: Record<LeaveStatus, string> = {
  en_attente: 'En attente', approuve: 'Approuvé', refuse: 'Refusé', annule: 'Annulé',
};
export const attendanceStatuses: Record<AttendanceStatus, string> = {
  present: 'Présent', retard: 'Retard', teletravail: 'Télétravail', absent: 'Absent',
};

const at = (day: string) => new Date(`${day}T00:00:00Z`);
const format = (options: Intl.DateTimeFormatOptions) => {
  const f = new Intl.DateTimeFormat('fr-FR', { ...options, timeZone: 'UTC' });
  return (day: string) => f.format(at(day));
};
export const shortDate = format({ day: 'numeric', month: 'short' });
export const fullDate = format({ day: 'numeric', month: 'long', year: 'numeric' });
export const weekDate = format({ weekday: 'long', day: 'numeric', month: 'long' });
export const monthName = (month: string) => format({ month: 'long', year: 'numeric' })(`${month}-01`);
export const period = (start: string, end: string) =>
  start === end ? fullDate(start) : `${shortDate(start)} → ${fullDate(end)}`;

/** Aujourd'hui selon l'appareil, au format AAAA-MM-JJ. */
export const today = () => new Intl.DateTimeFormat('en-CA').format(new Date());
export const shiftMonth = (month: string, by: number) => {
  const d = at(`${month}-01`);
  d.setUTCMonth(d.getUTCMonth() + by);
  return d.toISOString().slice(0, 7);
};
