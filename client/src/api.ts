import { t, translateError } from './i18n';

export type Role = 'admin_rh' | 'manager' | 'employe';
/** Pages que l'administrateur peut fermer à un rôle. */
export type Page = 'employes' | 'conges' | 'planning' | 'presences' | 'paie' | 'demandes' | 'evaluations';
export interface ClosedPages { manager: Page[]; employe: Page[] }
/** Compte vu par l'administrateur ; `reports` : nombre de personnes dont il est responsable. */
export interface Account {
  id: string; matricule: string; firstName: string; lastName: string; email: string; role: Role;
  isActive: boolean; mustChangePassword: boolean; reports: number;
}
/** Action de l'historique ; sans valeurs (`null`) quand le champ modifié est privé. */
export type HistoryItem = {
  id: number; actor: string | null; actorId: string | null; target: string | null; targetId: string | null; day: string; time: string;
} & (
  | { action: 'creation'; data: { role: Role } }
  | { action: 'modification'; data: { changes: Record<string, [string | boolean, string | boolean] | null> } }
  | { action: 'mot_de_passe'; data: object }
  | { action: 'acces'; data: { opened: string[]; closed: string[] } }
);
export interface User {
  id: string; firstName: string; lastName: string; email: string; role: Role;
  jobTitle: string; mustChangePassword: boolean;
  /** Absent tant que l'API n'est pas à jour. */
  closedPages?: Page[];
}
export interface Session { accessToken: string; user: User }
export type ContractType = 'cdi' | 'cdd' | 'stage' | 'freelance';
export interface ContractTemplate { title: string; articles: { title: string; text: string }[] }
export interface ContractSettings {
  signatory: string; signatoryRole: string; city: string;
  /** Vide : modèle d'origine. */
  templates: Record<ContractType, ContractTemplate | null>;
}
export interface Contract {
  id: string; type: ContractType; startDate: string; endDate: string | null; trialEnd: string | null; note: string | null;
  /** Motif d'un CDD, puis ce qui figure sur le contrat à signer. */
  reason: 'surcroit' | 'remplacement' | 'saisonnier' | null; reasonDetail: string | null;
  jobTitle: string | null; salary: number | null; workplace: string | null; weeklyHours: number | null; clauses: string | null;
}
export interface Departure {
  date: string; reason: 'demission' | 'licenciement' | 'fin_contrat' | 'fin_essai' | 'retraite' | 'autre';
}
export interface Deadline {
  employeeId: string; employee: string; kind: 'depart' | 'fin' | 'essai' | 'fin_manquante'; day: string | null;
}
export interface Employee {
  id: string; matricule: string; firstName: string; lastName: string; email: string; phone: string | null;
  jobTitle: string; departmentId: string | null; department: string | null; managerId: string | null;
  manager: string | null; role: Role; contract: ContractType; contractEnd: string | null; departureDate: string | null; hireDate: string;
  annualLeaveDays: number; isActive: boolean;
  birthDate?: string | null; address?: string | null; nationalId?: string | null; socialSecurity?: string | null;
  maritalStatus?: 'celibataire' | 'marie' | 'divorce' | 'veuf' | null; children?: number;
  emergencyName?: string | null; emergencyPhone?: string | null; salary?: number | null;
}
export interface Department { id: string; name: string; headcount: number }
export type LeaveType = 'conge_paye' | 'maladie' | 'sans_solde' | 'exceptionnel';
export type LeaveStatus = 'en_attente' | 'approuve' | 'refuse' | 'annule';
export interface Leave {
  id: string; employeeId: string; employee: string; type: LeaveType; startDate: string; endDate: string;
  days: number; reason: string | null; status: LeaveStatus; decisionComment: string | null;
  decidedBy: string | null; canDecide?: boolean;
}
export interface Holiday { day: string; name: string }
export interface Balance { allowance: number; taken: number; pending: number; remaining: number }
export interface TeamBalance extends Balance { employeeId: string; matricule: string; employee: string; department: string | null }
export type AttendanceStatus = 'present' | 'retard' | 'teletravail' | 'absent';
export interface Entry {
  day: string; status: AttendanceStatus | null; checkIn: string | null; checkOut: string | null; note: string | null;
  source?: 'manuel' | 'application' | 'pointeuse';
  /** En minutes ; vides sans calcul d'après les pointages. */
  worked?: number | null; late?: number | null; early?: number | null; incomplete?: boolean;
}
/** Mois d'une personne ; durées en minutes. */
export interface MonthSummary {
  employeeId: string; employee: string; days: number; worked: number; lateDays: number; late: number; early: number;
  absent: number; incomplete: number;
}
export interface TimeclockSettings {
  mode: 'aucune' | 'fichier' | 'appareils'; since: string; markAbsent: boolean; pairing: 'premier_dernier' | 'paires';
  duplicateMinutes: number; countEarly: boolean; appClock: 'tous' | 'teletravail' | 'aucun';
}
export type ClockModel = 'zk_reseau' | 'zk_adms' | 'zk_visage' | 'zk_ancien' | 'zk_usb' | 'zk_logiciel' | 'autre';
export type ClockConnection = 'push' | 'agent' | 'direct' | 'api' | 'fichier';
export interface ClockDevice {
  id: string; name: string; model: ClockModel; connection: ClockConnection; isActive: boolean; host: string | null; port: number;
  protocol: 'tcp' | 'udp'; hasCommKey: boolean; syncMinutes: number; serial: string | null; allowedIp: string | null;
  lastIp: string | null; hasKey: boolean; seenSecondsAgo: number | null; lastError: string | null; lastPunchAt: string | null;
}
/** Une fin avant le début tombe le lendemain. Jours : 1 = lundi … 7 = dimanche. */
export interface Shift {
  id: string; name: string; start: string; end: string; breakMinutes: number; lateMinutes: number; days: number[]; isDefault: boolean;
}
export interface Timeclock {
  settings: TimeclockSettings; shifts: Shift[]; devices: ClockDevice[]; models: Record<ClockModel, ClockConnection[]>;
  hosted: boolean; pushHost: string | null;
}
export interface ClockPerson {
  id: string; name: string; matricule: string; jobTitle: string; isActive: boolean; clockId: string | null; lastPunch: string | null;
  shifts: { startDate: string; shiftId: string }[];
}
export interface UnknownPin { pin: string; name: string | null; count: number; last: string | null; suggestion: string | null }
export interface ImportPreview {
  headers: string[]; sample: string[][]; mapping: { pin: number; date: number; times: number[]; order: 'auto' | 'jma' | 'mja' };
  detectedOrder: 'jma' | 'mja'; rows: number; punches: number; people: number; unknown: string[]; unknownCount: number;
  invalid: number; invalidRows: number[]; from: string | null; to: string | null; beforeSince: number;
}
export interface ImportResult { received: number; added: number; rejected: number; unknown: number }
export interface DayPerson extends Entry {
  employeeId: string; employee: string; jobTitle: string; leave: LeaveType | null; canEdit: boolean;
}
export interface PayLine { label: string; detail?: string; amount: number }
export interface Payslip {
  month: string; currency: string; base: number; gross: number; net: number; employerCost: number;
  earnings: PayLine[]; contributions: PayLine[]; taxes: PayLine[]; nonTaxable: PayLine[]; deductions: PayLine[];
  employer: PayLine[];
  /** Absent des fiches validées avant les notes de frais. */
  reimbursements?: PayLine[];
  counts: {
    workedDays: number; absentDays: number; unpaidDays: number; lateDays: number;
    overtimeHours: number; weekendHours: number; missingDays: number;
    /** Absents des fiches validées avant la gestion des jours fériés. */
    holidayDays?: number; holidayHours?: number;
  };
}
export interface PayRow {
  employeeId: string; employee: string; jobTitle: string; validated: boolean; noSalary: boolean;
  net: number; currency: string;
  /** À valider avec les autres : ni validée, ni sans salaire, ni dernière fiche d'un départ. */
  ready: boolean; missingDays: number;
}
export interface PayItem {
  id: string; month: string | null; kind: 'prime' | 'retenue'; label: string; amount: number; taxable: boolean;
}
export interface PayDetail {
  employee: { name: string }; payslip: Payslip; validated: boolean; noSalary: boolean;
  items: PayItem[]; baseSalary: number | null;
  /** Avances et prêts encore dus après cette fiche. */
  loanBalance?: number; lastPayslip?: boolean;
}
export interface Loan {
  id: string; employeeId: string; employee: string; kind: 'avance' | 'pret'; amount: number; reason: string | null;
  status: LeaveStatus; installment: number | null; firstMonth: string | null; decisionComment: string | null;
  decidedBy: string | null; remaining: number; canDecide: boolean;
  /** Sans mois : versement direct, hors paie. */
  repayments: { id: string; month: string | null; amount: number; day: string }[];
}
export interface Expense {
  id: string; employeeId: string; employee: string; category: 'transport' | 'repas' | 'hebergement' | 'fournitures' | 'autre';
  day: string; amount: number; note: string | null; status: LeaveStatus; decisionComment: string | null; decidedBy: string | null;
  /** Nom du fichier joint. */
  receipt: string;
  /** Remboursée sur la paie de ce mois, ou versée directement ce jour-là. */
  paidMonth: string | null; paidOn: string | null; canDecide: boolean;
}
export interface AdminRequest {
  id: string; employeeId: string; employee: string; note: string | null; status: LeaveStatus;
  type: 'attestation_travail' | 'attestation_salaire' | 'certificat_travail' | 'autre';
  decisionComment: string | null; decidedBy: string | null; createdOn: string; canDecide: boolean;
  /** Présente quand un document a été établi. */
  reference: string | null;
}
export interface Review {
  id: string; kind: 'annuel' | 'essai' | 'suivi'; day: string; status: 'preparation' | 'partagee' | 'terminee';
  reviewer: string | null; selfReview: string | null;
  /** Vides pour la personne évaluée tant que l'évaluation n'est pas partagée. */
  strengths: string | null; improvements: string | null; summary: string | null; rating: number | null;
  employeeComment: string | null; completedOn: string | null;
}
export interface Objective {
  id: string; title: string; dueOn: string | null; status: 'en_cours' | 'atteint' | 'partiel' | 'non_atteint';
}
export interface PersonReviews { canReview: boolean; reviews: Review[]; objectives: Objective[] }
/** Personne à évaluer et sa dernière évaluation, s'il y en a une. */
export interface ReviewedPerson {
  id: string; name: string; jobTitle: string; kind: Review['kind'] | null; day: string | null;
  status: Review['status'] | null; rating: number | null; objectives: number;
}
export interface CnssDeclaration {
  quarter: string; months: [string, string, string]; company: PayrollSettings['company']; currency: string;
  lines: { employeeId: string; matricule: string; name: string; nationalId: string | null; socialSecurity: string | null; months: (number | null)[]; total: number }[];
  totals: { months: number[]; salaries: number };
  contributions: { label: string; employee: number; employer: number; total: number }[];
  pending: { employeeId: string; name: string; month: string }[];
}
export type DayKind = 'semaine' | 'weekend' | 'ferie';
export interface Overtime {
  id: string; employeeId: string; employee: string; day: string; minutes: number; reason: string | null;
  status: LeaveStatus; decisionComment: string | null; decidedBy: string | null; canDecide: boolean; canCancel: boolean;
}
/** Dépassement relevé par les présences, sans demande. */
export interface DetectedOvertime { employeeId: string; employee: string; day: string; kind: DayKind; minutes: number }
/** Demande concernée par une notification. */
type NotifiedRequest =
  | { about: 'conge'; type: LeaveType; startDate: string; endDate: string }
  | { about: 'pret'; type: Loan['kind'] }
  | { about: 'frais'; type: Expense['category']; amount: number }
  | { about: 'administrative'; type: AdminRequest['type'] }
  | { about: 'heures'; day: string; minutes: number };
export type Notification = { id: string; read: boolean; day: string } & (
  | { kind: 'demande'; data: NotifiedRequest & { employee: string } }
  | { kind: 'decision'; data: NotifiedRequest & { status: 'approuve' | 'refuse' | 'annule' } }
  | { kind: 'paie'; data: { month: string } }
  | { kind: 'evaluation'; data: { step: 'ouverte' | 'partagee' | 'terminee'; employee: string } }
  | { kind: 'echeance'; data: Deadline }
);
/** Départ, montants proposés et choix enregistrés pour le solde de tout compte. */
export interface Settlement {
  date: string; reason: Departure['reason']; currency: string;
  proposal: { accrued: number; taken: number; months: number; leaveDays: number; severance: number };
  saved: { leaveDays: number; noticeMonths: number; severance: number; severanceTaxable: boolean } | null;
}
export interface PayrollSettings {
  company: { name: string; address: string; taxId: string; socialId: string };
  currency: string; monthlyDays: number; monthlyHours: number; dailyHours: number; breakMinutes: number;
  overtimeMinMinutes: number; overtimeRate: number; overtimeApproval: boolean; weekendRate: number; holidayRate: number; lateDeduction: number;
  severanceDaysPerMonth: number; severanceCapMonths: number;
  contributions: { label: string; employeeRate: number; employerRate: number }[];
  tax: {
    professionalRate: number; professionalCap: number; headOfFamily: number; perChild: number;
    maxChildren: number; solidarityRate: number; solidarityRate2027: number; brackets: { upTo: number | null; rate: number }[];
  };
}
export interface Dashboard {
  today: string; headcount: number; present: number; late: number; absent: number; onLeave: number;
  pendingLeaves: number; departments: { name: string; count: number }[];
  trend: { day: string; present: number; absent: number }[];
  upcoming: { employeeId: string; employee: string; type: LeaveType; startDate: string; endDate: string }[];
  /** Absent tant que l'API n'est pas à jour : l'interface peut être mise en ligne avant elle. */
  deadlines?: Deadline[];
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message);
  }
}

// Le jeton d'accès reste en mémoire ; le jeton de rafraîchissement est un cookie httpOnly.
let accessToken: string | null = null;
let refreshing: Promise<Session | null> | null = null;

/** Jour de l'entreprise (AAAA-MM-JJ), joint par le serveur à chaque réponse. */
export let serverDay: string | null = null;

export async function request<T>(path: string, body?: unknown, method?: string, extra?: Record<string, string>): Promise<T> {
  const headers: Record<string, string> = { ...extra };
  // Un fichier part tel quel ; le reste part en JSON.
  if (body !== undefined) headers['Content-Type'] = body instanceof Blob ? body.type || 'application/octet-stream' : 'application/json';
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  const res = await fetch(`/api${path}`, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers,
    body: body === undefined || body instanceof Blob ? body : JSON.stringify(body),
  }).catch(() => {
    throw new ApiError(0, t('Serveur injoignable.'));
  });
  serverDay = res.headers.get('X-Server-Day') ?? serverDay;
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, translateError(data.message ?? 'Une erreur est survenue.'), data.code);
  return data as T;
}

let onSessionLost: () => void = () => {};
export function watchSessionLost(listener: () => void): void {
  onSessionLost = listener;
}

export function keepSession(session: Session | null): Session | null {
  accessToken = session?.accessToken ?? null;
  return session;
}

/** Un seul rafraîchissement à la fois, y compris entre onglets : le jeton est à usage unique. */
export function refreshSession(): Promise<Session | null> {
  refreshing ??= navigator.locks
    .request('refresh-session', () => request<Session>('/auth/refresh', undefined, 'POST'))
    .then(keepSession, () => keepSession(null))
    .finally(() => { refreshing = null; });
  return refreshing;
}

/** Requête authentifiée : rejoue une fois après rafraîchissement si le jeton a expiré. */
export async function api<T>(path: string, body?: unknown, method?: string, extra?: Record<string, string>): Promise<T> {
  try {
    return await request<T>(path, body, method, extra);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      if (await refreshSession()) return request<T>(path, body, method, extra);
      onSessionLost();
    }
    throw error;
  }
}

/** Télécharge un fichier protégé ; rejoue une fois après rafraîchissement du jeton. */
export async function download(path: string, filename: string): Promise<void> {
  const get = () => fetch(`/api${path}`, {
    headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
  }).catch(() => {
    throw new ApiError(0, t('Serveur injoignable.'));
  });
  let res = await get();
  if (res.status === 401 && await refreshSession()) res = await get();
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, translateError(data.message ?? 'Téléchargement impossible.'));
  }
  const url = URL.createObjectURL(await res.blob());
  const link = Object.assign(document.createElement('a'), { href: url, download: filename });
  link.click();
  // Le navigateur lit l'adresse après le clic : on la libère un peu plus tard.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
