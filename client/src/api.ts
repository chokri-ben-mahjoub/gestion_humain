import { t, translateError } from './i18n';

export type Role = 'admin_rh' | 'manager' | 'employe';
export interface User {
  id: string; firstName: string; lastName: string; email: string; role: Role;
  jobTitle: string; mustChangePassword: boolean;
}
export interface Session { accessToken: string; user: User }
export interface Employee {
  id: string; matricule: string; firstName: string; lastName: string; email: string; phone: string | null;
  jobTitle: string; departmentId: string | null; department: string | null; managerId: string | null;
  manager: string | null; role: Role; contract: 'cdi' | 'cdd' | 'stage' | 'freelance'; hireDate: string;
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
export interface Balance { allowance: number; taken: number; pending: number; remaining: number }
export type AttendanceStatus = 'present' | 'retard' | 'teletravail' | 'absent';
export interface Entry {
  day: string; status: AttendanceStatus | null; checkIn: string | null; checkOut: string | null; note: string | null;
}
export interface DayPerson extends Entry {
  employeeId: string; employee: string; jobTitle: string; leave: LeaveType | null; canEdit: boolean;
}
export interface Dashboard {
  today: string; headcount: number; present: number; late: number; absent: number; onLeave: number;
  pendingLeaves: number; departments: { name: string; count: number }[];
  trend: { day: string; present: number; absent: number }[];
  upcoming: { employeeId: string; employee: string; type: LeaveType; startDate: string; endDate: string }[];
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message);
  }
}

// Le jeton d'accès reste en mémoire ; le jeton de rafraîchissement est un cookie httpOnly.
let accessToken: string | null = null;
let refreshing: Promise<Session | null> | null = null;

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

/** Télécharge un fichier protégé : le lien seul ne porterait pas le jeton. */
export async function download(path: string, name: string): Promise<void> {
  const get = () => fetch(`/api${path}`, { headers: { Authorization: `Bearer ${accessToken}` } });
  let res = await get();
  if (res.status === 401 && await refreshSession()) res = await get();
  if (!res.ok) throw new ApiError(res.status, t('Téléchargement impossible.'));
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
