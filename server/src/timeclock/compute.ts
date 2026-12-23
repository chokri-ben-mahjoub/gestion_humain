/** Horaire de travail ; une fin avant le début (ou égale) tombe le lendemain. */
export interface Shift {
  id: string; name: string; start: string; end: string; breakMinutes: number; lateMinutes: number;
  /** 1 = lundi … 7 = dimanche. */
  days: number[]; isDefault: boolean;
}
export interface Rules { pairing: 'premier_dernier' | 'paires'; duplicateMinutes: number; countEarly: boolean }
export interface DayResult {
  status: 'present' | 'retard' | 'absent'; checkIn: string | null; checkOut: string | null;
  worked: number | null; late: number; early: number; incomplete: boolean;
}

const DAY = 1440;
// Les instants sont des minutes écoulées à l'heure de l'entreprise, sans fuseau.
export const dayStart = (day: string) => Date.parse(`${day}T00:00:00Z`) / 60_000;
export const addDays = (day: string, n: number) => new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10);
export const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay() || 7;
export const clock = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const timeOf = (instant: number) => {
  const m = ((instant % DAY) + DAY) % DAY;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

export const isNight = (shift: Shift) => clock(shift.end) <= clock(shift.start);

export function bounds(shift: Shift, day: string): { start: number; end: number } {
  const base = dayStart(day);
  return { start: base + clock(shift.start), end: base + clock(shift.end) + (isNight(shift) ? DAY : 0) };
}

/**
 * Instant à partir duquel un pointage appartient à la journée suivante. Il tombe aux deux tiers du repos :
 * rester tard est plus courant qu'arriver très tôt.
 */
export function cut(shift: Shift, day: string, next: Shift): number {
  const { end } = bounds(shift, day);
  return Math.round(end + ((bounds(next, addDays(day, 1)).start - end) * 2) / 3);
}

/** Temps de présence d'une saisie ; un départ avant l'arrivée est le lendemain. */
export const spanOf = (checkIn: string, checkOut: string) => (clock(checkOut) - clock(checkIn) + DAY) % DAY;

/** Pause retirée seulement d'une présence assez longue pour en comporter une. */
export const withoutBreak = (span: number, normal: number, pause: number) => Math.max(0, span - (span > normal / 2 ? pause : 0));

/** Résultat d'une journée d'après ses pointages triés ; rien s'il n'y a rien à enregistrer. */
export function computeDay(input: {
  day: string; shift: Shift; punches: number[]; now: number; cut: number;
  /** Travail attendu ce jour-là : ni repos, ni férié, ni congé. */
  expected: boolean;
  /** Une absence peut être déduite de l'absence de pointage. */
  canBeAbsent: boolean;
}, rules: Rules): DayResult | null {
  const { shift, now, expected } = input;
  const { start, end } = bounds(shift, input.day);
  const punches: number[] = [];
  for (const p of input.punches) if (!punches.length || p - punches.at(-1)! >= rules.duplicateMinutes) punches.push(p);

  if (!punches.length) {
    if (!expected || !input.canBeAbsent || now <= end) return null;
    return { status: 'absent', checkIn: null, checkOut: null, worked: null, late: 0, early: 0, incomplete: false };
  }

  let arrival: number | null = punches[0]!;
  let departure: number | null = punches.length > 1 ? punches.at(-1)! : null;
  // Un seul pointage en fin de journée est un départ : l'arrivée a été oubliée.
  if (departure === null && arrival > (start + end) / 2 && (arrival >= end || now > end)) {
    departure = arrival;
    arrival = null;
  }
  const late = expected && arrival !== null && arrival > start + shift.lateMinutes ? arrival - start : 0;
  const early = expected && departure !== null && now > end && departure < end - shift.lateMinutes ? end - departure : 0;

  let worked: number | null = null;
  let incomplete = arrival === null || (departure === null && now >= input.cut);
  if (arrival !== null && departure !== null) {
    // Avant l'heure prévue, le temps n'est compté que si l'entreprise le veut.
    const from = (p: number) => (expected && !rules.countEarly ? Math.max(p, start) : p);
    const complete = punches.length % 2 === 0;
    if (rules.pairing === 'paires' && punches.length > 2 && complete) {
      worked = 0;
      for (let i = 0; i < punches.length; i += 2) worked += Math.max(0, from(punches[i + 1]!) - from(punches[i]!));
    } else {
      worked = withoutBreak(Math.max(0, from(departure) - from(arrival)), end - start - shift.breakMinutes, shift.breakMinutes);
      if (rules.pairing === 'paires' && !complete && now >= input.cut) incomplete = true;
    }
  }
  return {
    status: late ? 'retard' : 'present', checkIn: arrival === null ? null : timeOf(arrival),
    checkOut: departure === null ? null : timeOf(departure), worked, late, early, incomplete,
  };
}
