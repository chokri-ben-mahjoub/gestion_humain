import { spanOf, withoutBreak } from '../timeclock/compute.js';
import type { Settings } from './settings.js';

const EXPENSES = {
  transport: 'Transport', repas: 'Repas', hebergement: 'Hébergement', fournitures: 'Fournitures', autre: 'Autre dépense',
};

export interface PayInput {
  month: string;
  /** Dernier jour pris en compte (aujourd'hui) : au-delà, rien n'est encore connu. */
  today: string;
  baseSalary: number;
  hireDate: string;
  /** Dernier jour travaillé, si un départ est enregistré. */
  departureDate: string | null;
  married: boolean;
  children: number;
  attendance: { day: string; status: string; checkIn: string | null; checkOut: string | null; /** Temps calculé par la pointeuse, pause déjà déduite. */ worked?: number | null }[];
  /** Congés approuvés qui touchent le mois. */
  leaves: { type: string; startDate: string; endDate: string }[];
  /** Mensualités dues ce mois-ci sur les avances et prêts. */
  loans: { id: string; kind: 'avance' | 'pret'; due: number }[];
  /** Notes de frais approuvées et pas encore remboursées. */
  expenses: { id: string; category: keyof typeof EXPENSES; day: string; amount: number }[];
  /** Jours fériés du mois. */
  holidays: string[];
  /**
   * Heures supplémentaires validées, si la paie ne paie qu'elles : les dépassements relevés par les présences
   * sont alors ignorés.
   */
  overtime?: { day: string; minutes: number }[];
  items: { kind: 'prime' | 'retenue'; label: string; detail?: string; amount: number; taxable: boolean; /** Versée une fois : son impôt n'est pas multiplié par douze. */ exceptional?: boolean }[];
}

export interface Line { label: string; detail?: string; amount: number }

export interface Payslip {
  month: string;
  currency: string;
  base: number;
  /** Ce qui compose le brut soumis à cotisations et impôt. */
  earnings: Line[];
  gross: number;
  contributions: Line[];
  taxes: Line[];
  nonTaxable: Line[];
  deductions: Line[];
  /** Part des retenues qui rembourse chaque avance ou prêt. */
  repayments: { loanId: string; amount: number }[];
  /** Notes de frais remboursées avec cette fiche ; hors brut et hors impôt. Absent des fiches plus anciennes. */
  reimbursements?: (Line & { expenseId: string })[];
  net: number;
  employer: Line[];
  employerCost: number;
  counts: {
    workedDays: number; absentDays: number; unpaidDays: number; lateDays: number;
    overtimeHours: number; weekendHours: number; missingDays: number;
    /** Fériés tombant un jour de semaine, et heures travaillées ces jours-là. */
    holidayDays: number; holidayHours: number;
  };
}

/** Arrondi au millime. */
const round = (value: number) => Math.round((value + Number.EPSILON) * 1000) / 1000;
const total = (lines: Line[]) => round(lines.reduce((sum, l) => sum + l.amount, 0));
const percent = (value: number) => `${String(value).replace('.', ',')} %`;
const figure = (value: number) => String(Math.round(value * 100) / 100).replace('.', ',');

function monthDays(month: string): { day: string; weekend: boolean }[] {
  const days = [];
  for (let t = Date.parse(`${month}-01`); new Date(t).toISOString().startsWith(month); t += 86_400_000) {
    const date = new Date(t);
    days.push({ day: date.toISOString().slice(0, 10), weekend: date.getUTCDay() % 6 === 0 });
  }
  return days;
}

/** Impôt annuel par tranches progressives. */
export function progressiveTax(annual: number, brackets: Settings['tax']['brackets']): number {
  let tax = 0;
  let floor = 0;
  for (const { upTo, rate } of brackets) {
    const ceiling = upTo ?? Infinity;
    if (annual > floor) tax += ((Math.min(annual, ceiling) - floor) * rate) / 100;
    floor = ceiling;
  }
  return tax;
}

export type DayKind = 'semaine' | 'weekend' | 'ferie';

/** Nature d'un jour : un férié tombant le week-end reste un jour de week-end. */
export function dayKind(day: string, holidays: Set<string>): DayKind {
  const weekend = new Date(`${day}T00:00:00Z`).getUTCDay() % 6 === 0;
  return weekend ? 'weekend' : holidays.has(day) ? 'ferie' : 'semaine';
}

/** Minutes payées en plus pour une journée pointée : tout le week-end et le férié, en semaine le dépassement à partir du seuil. */
export function extraMinutes(
  entry: { checkIn: string | null; checkOut: string | null; worked?: number | null }, kind: DayKind, settings: Settings,
): number {
  if (!entry.checkIn || !entry.checkOut) return 0;
  const worked = Math.max(0, entry.worked ?? withoutBreak(spanOf(entry.checkIn, entry.checkOut), settings.dailyHours * 60, settings.breakMinutes));
  if (kind !== 'semaine') return worked;
  const extra = worked - settings.dailyHours * 60;
  return extra > 0 && extra >= settings.overtimeMinMinutes ? extra : 0;
}

export function computePayslip(input: PayInput, settings: Settings): Payslip {
  const { baseSalary: base } = input;
  const dayRate = base / settings.monthlyDays;
  const hourRate = base / settings.monthlyHours;
  const holidays = new Set(input.holidays);
  const entries = new Map(input.attendance.map((a) => [a.day, a]));

  const counts = {
    workedDays: 0, absentDays: 0, unpaidDays: 0, lateDays: 0, overtimeHours: 0, weekendHours: 0, missingDays: 0,
    holidayDays: 0, holidayHours: 0,
  };
  let beforeHire = 0;
  let afterDeparture = 0;
  let workingDays = 0;
  let overtime = 0;
  let weekend = 0;
  let holiday = 0;

  const add = (kind: DayKind, minutes: number) => {
    if (kind === 'weekend') weekend += minutes;
    else if (kind === 'ferie') holiday += minutes;
    else overtime += minutes;
  };
  const approved = new Map<string, number>();
  for (const o of input.overtime ?? []) approved.set(o.day, (approved.get(o.day) ?? 0) + o.minutes);

  for (const { day, weekend: isWeekend } of monthDays(input.month)) {
    const departed = input.departureDate !== null && day > input.departureDate;
    if (day < input.hireDate || departed) {
      if (!isWeekend) {
        workingDays++;
        if (departed) afterDeparture++;
        else beforeHire++;
      }
      continue;
    }
    // Un férié tombant le week-end reste un jour de week-end.
    const isHoliday = !isWeekend && holidays.has(day);
    const kind: DayKind = isWeekend ? 'weekend' : isHoliday ? 'ferie' : 'semaine';
    if (!isWeekend && !isHoliday) workingDays++;
    const entry = entries.get(day);
    const leave = input.leaves.find((l) => l.startDate <= day && day <= l.endDate);
    if (entry && entry.status !== 'absent') {
      counts.workedDays++;
      if (entry.status === 'retard' && !isHoliday) counts.lateDays++;
      if (!input.overtime) add(kind, extraMinutes(entry, kind, settings));
    }
    add(kind, approved.get(day) ?? 0);
    if (isWeekend) continue;
    // Chômé et payé : ni absence, ni congé décompté, ni saisie attendue.
    if (isHoliday) {
      counts.holidayDays++;
      continue;
    }
    // Un congé approuvé prime sur la présence « absent » : seul le congé sans solde est retenu.
    if (leave) {
      if (leave.type === 'sans_solde' && (!entry || entry.status === 'absent')) counts.unpaidDays++;
    } else if (entry?.status === 'absent') counts.absentDays++;
    else if (!entry && day < input.today) counts.missingDays++;
  }

  counts.overtimeHours = round(overtime / 60);
  counts.weekendHours = round(weekend / 60);
  counts.holidayHours = round(holiday / 60);

  // Un mois entièrement non travaillé retire tout le salaire, quel que soit son nombre de jours ouvrés ;
  // un mois partiel ne retire jamais davantage.
  const off = beforeHire + afterDeparture + counts.absentDays + counts.unpaidDays;
  const offRate = off >= workingDays ? base / off : Math.min(dayRate, base / off);

  const earnings: Line[] = [{ label: 'Salaire de base', amount: round(base) }];
  const unworked = (label: string, n: number) => {
    if (n) earnings.push({ label, detail: `${n} j`, amount: -round(n * offRate) });
  };
  unworked('Avant la date d’embauche', beforeHire);
  unworked('Après la date de départ', afterDeparture);
  unworked('Absences non justifiées', counts.absentDays);
  unworked('Congé sans solde', counts.unpaidDays);
  const extraHours = (label: string, hours: number, coefficient: number) => {
    if (hours) {
      earnings.push({
        label, detail: `${figure(hours)} h × ${figure(coefficient)}`, amount: round(hours * hourRate * coefficient),
      });
    }
  };
  extraHours('Heures supplémentaires', counts.overtimeHours, settings.overtimeRate);
  extraHours('Heures de week-end', counts.weekendHours, settings.weekendRate);
  extraHours('Heures de jour férié', counts.holidayHours, settings.holidayRate);
  const toLine = (i: PayInput['items'][number]): Line => ({ label: i.label, ...(i.detail && { detail: i.detail }), amount: round(i.amount) });
  const primes = input.items.filter((i) => i.kind === 'prime');
  earnings.push(...primes.filter((p) => p.taxable).map(toLine));
  const gross = Math.max(0, total(earnings));

  const contributions = settings.contributions.filter((c) => c.employeeRate).map((c) => ({
    label: c.label, detail: percent(c.employeeRate), amount: round((gross * c.employeeRate) / 100),
  }));
  const employer = settings.contributions.filter((c) => c.employerRate).map((c) => ({
    label: c.label, detail: percent(c.employerRate), amount: round((gross * c.employerRate) / 100),
  }));

  // Impôt calculé sur l'année à partir du mois, puis ramené au douzième.
  const { tax } = settings;
  // Une indemnité versée une seule fois s'ajoute à l'année sans être multipliée.
  const once = gross ? Math.min(1, total(primes.filter((p) => p.taxable && p.exceptional)) / gross) : 0;
  const afterContributions = Math.max(0, gross - total(contributions));
  const yearly = afterContributions * (1 - once) * 12;
  const family = (input.married || input.children > 0 ? tax.headOfFamily : 0)
    + Math.min(input.children, tax.maxChildren) * tax.perChild;
  const taxableOf = (income: number) =>
    Math.max(0, income - Math.min((income * tax.professionalRate) / 100, tax.professionalCap) - family);
  /** Part du mois : un douzième de l'année normale, plus tout ce que l'indemnité ajoute à l'impôt annuel. */
  const monthly = (annual: (taxable: number) => number) => {
    const usual = annual(taxableOf(yearly));
    return round(usual / 12 + (once ? annual(taxableOf(yearly + afterContributions * once)) - usual : 0));
  };
  const incomeTax = monthly((taxable) => progressiveTax(taxable, tax.brackets));
  // La contribution de solidarité épargne les revenus de la tranche à 0 %.
  const exempt = tax.brackets[0]?.rate === 0 ? tax.brackets[0].upTo ?? Infinity : 0;
  const solidarityRate = input.month >= '2027-01' ? tax.solidarityRate2027 : tax.solidarityRate;
  const solidarity = monthly((taxable) => (taxable > exempt ? (taxable * solidarityRate) / 100 : 0));
  const taxes: Line[] = [
    { label: 'Impôt sur le revenu (IRPP)', amount: incomeTax },
    { label: 'Contribution de solidarité', detail: percent(solidarityRate), amount: solidarity },
  ].filter((l) => l.amount);

  const nonTaxable = primes.filter((p) => !p.taxable).map(toLine);
  const deductions: Line[] = input.items.filter((i) => i.kind === 'retenue').map(toLine);
  if (counts.lateDays && settings.lateDeduction) {
    deductions.push({
      label: 'Retards', detail: `${counts.lateDays} j`, amount: round(counts.lateDays * settings.lateDeduction),
    });
  }

  // Un remboursement ne rend jamais le net négatif : le reste est reporté.
  const repayments: Payslip['repayments'] = [];
  let available = round(gross - total(contributions) - total(taxes) + total(nonTaxable) - total(deductions));
  for (const loan of input.loans) {
    const repaid = round(Math.min(loan.due, Math.max(0, available)));
    if (!repaid) continue;
    available = round(available - repaid);
    repayments.push({ loanId: loan.id, amount: repaid });
    deductions.push({ label: loan.kind === 'avance' ? 'Remboursement d’avance' : 'Remboursement de prêt', amount: repaid });
  }

  // Ajoutées après les retenues : un prêt ne se rembourse pas sur l'argent avancé par la personne.
  const reimbursements = input.expenses.map((x) => ({
    expenseId: x.id, label: EXPENSES[x.category], detail: x.day.split('-').reverse().join('/'), amount: round(x.amount),
  }));

  return {
    month: input.month,
    currency: settings.currency,
    base: round(base),
    earnings,
    gross,
    contributions,
    taxes,
    nonTaxable,
    deductions,
    repayments,
    reimbursements,
    net: round(available + total(reimbursements)),
    employer,
    employerCost: round(gross + total(employer) + total(nonTaxable)),
    counts,
  };
}
