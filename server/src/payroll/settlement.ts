import PDFDocument from 'pdfkit';
import { workingDays } from '../days.js';
import type { Line, PayInput } from './compute.js';
import { INK, LINE, MUTED, date, money, plain, type Sheet } from './pdf.js';
import type { Settings } from './settings.js';

export interface Settlement {
  reason: string;
  leaveDays: number;
  noticeMonths: number;
  severance: number;
  severanceTaxable: boolean;
}

const round = (value: number, unit = 1000) => Math.round((value + Number.EPSILON) * unit) / unit;
const figure = (value: number) => String(value).replace('.', ',');

/** Lignes ajoutées à la dernière fiche. Le préavis d'un démissionnaire est retenu, celui des autres est payé. */
export function settlementItems(s: Settlement, baseSalary: number, settings: Settings): PayInput['items'] {
  const resigned = s.reason === 'demission';
  return [
    {
      kind: 'prime' as const, label: 'Indemnité de congés non pris', detail: `${figure(s.leaveDays)} j`,
      amount: round((s.leaveDays * baseSalary) / settings.monthlyDays), taxable: true, exceptional: true,
    },
    {
      kind: resigned ? 'retenue' as const : 'prime' as const, label: 'Préavis non effectué', detail: `${figure(s.noticeMonths)} mois`,
      amount: round(s.noticeMonths * baseSalary), taxable: !resigned, exceptional: true,
    },
    {
      kind: 'prime' as const, label: s.reason === 'licenciement' ? 'Indemnité de licenciement' : 'Indemnité de départ',
      amount: round(s.severance), taxable: s.severanceTaxable, exceptional: true,
    },
  ].filter((i) => i.amount > 0);
}

export interface ProposalInput {
  hireDate: string;
  departureDate: string;
  reason: string;
  contract: string;
  annualLeaveDays: number;
  baseSalary: number;
  /** Congés payés approuvés. */
  leaves: { startDate: string; endDate: string }[];
  holidays: ReadonlySet<string>;
}

/** Mois entiers de service, dernier jour travaillé compris. */
export function monthsOfService(hireDate: string, departureDate: string): number {
  const end = new Date(Date.parse(departureDate) + 86_400_000).toISOString();
  const [y1, m1, d1] = hireDate.split('-').map(Number) as [number, number, number];
  const [y2, m2, d2] = end.slice(0, 10).split('-').map(Number) as [number, number, number];
  // Embauche un 31 : le mois est complet au dernier jour d'un mois plus court.
  const lastDay = new Date(Date.UTC(y2, m2, 0)).getUTCDate();
  return Math.max(0, (y2 - y1) * 12 + m2 - m1 - (d2 < Math.min(d1, lastDay) ? 1 : 0));
}

/** Montants proposés, que les RH corrigent. Les congés reportés d'une année précédente ne sont pas connus. */
export function propose(p: ProposalInput, settings: Settings) {
  const year = p.departureDate.slice(0, 4);
  const first = `${year}-01-01`;
  const from = p.hireDate > first ? p.hireDate : first;
  const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000 + 1;
  const accrued = round((p.annualLeaveDays * days(from, p.departureDate)) / days(first, `${year}-12-31`), 100);
  const taken = p.leaves.reduce((sum, l) => sum + workingDays(
    l.startDate > first ? l.startDate : first, l.endDate < p.departureDate ? l.endDate : p.departureDate, p.holidays,
  ), 0);
  const months = monthsOfService(p.hireDate, p.departureDate);
  const severance = p.reason === 'licenciement' && p.contract === 'cdi'
    ? round(Math.min((months * settings.severanceDaysPerMonth * p.baseSalary) / settings.monthlyDays, settings.severanceCapMonths * p.baseSalary))
    : 0;
  return {
    accrued, taken, months, severance,
    // Au demi-jour le plus proche ; un indépendant n'acquiert pas de congés.
    leaveDays: p.contract === 'freelance' ? 0 : Math.max(0, round(accrued - taken, 2)),
  };
}

const REASONS: Record<string, string> = {
  demission: 'Démission', licenciement: 'Licenciement', fin_contrat: 'Fin de contrat', fin_essai: 'Fin de période d’essai',
  retraite: 'Retraite', autre: 'Autre motif',
};

/** Reçu à signer, établi à partir de la dernière fiche validée. */
export function renderReceipt({ company, employee, payslip: p }: Sheet, reason: string): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: 56, info: { Title: `Solde de tout compte ${employee.matricule}` } });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;
  const rule = () => {
    doc.moveTo(left, doc.y).lineTo(left + width, doc.y).strokeColor(LINE).stroke();
    doc.y += 6;
  };

  doc.fillColor(INK).font('Helvetica-Bold').fontSize(13).text(plain(company.name), { width });
  doc.font('Helvetica').fontSize(9).fillColor(MUTED);
  for (const value of [company.address, company.taxId && `Matricule fiscal : ${company.taxId}`,
    company.socialId && `N° employeur CNSS : ${company.socialId}`]) if (value) doc.text(plain(value), { width });
  doc.moveDown(2).fillColor(INK).font('Helvetica-Bold').fontSize(17).text('Reçu pour solde de tout compte', { width, align: 'center' });
  const who = [`${employee.name}, matricule ${employee.matricule}`, employee.nationalId && `titulaire de la CIN n° ${employee.nationalId}`,
    `employé(e) du ${date(employee.hireDate)} au ${date(employee.departureDate!)} au poste de ${employee.jobTitle}`].filter(Boolean).join(', ');
  doc.moveDown(1.2).font('Helvetica').fontSize(10.5).text(plain(
    `Je soussigné(e) ${who}, reconnais avoir reçu de ${company.name} la somme nette de ${money(p.net)} ${p.currency}, `
    + 'pour solde de tout compte, en paiement des sommes détaillées ci-dessous.'), { width, align: 'justify', lineGap: 3 });
  doc.moveDown(0.5).text(plain(`Motif du départ : ${REASONS[reason] ?? reason}.`), { width });
  doc.moveDown(1);
  rule();

  const row = (label: string, value: number, bold = false) => {
    if (doc.y > doc.page.height - 100) doc.addPage();
    const y = doc.y;
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(10).fillColor(INK).text(plain(label), left, y, { width: width - 130 });
    const next = doc.y;
    doc.text(money(value), left + width - 120, y, { width: 120, align: 'right' });
    doc.y = next + 4;
  };
  const rows = (lines: Line[], sign = 1) => lines.forEach((l) => row(l.detail ? `${l.label} (${l.detail})` : l.label, sign * l.amount));
  rows(p.earnings);
  row('Total brut', p.gross, true);
  rows(p.contributions, -1);
  rows(p.taxes, -1);
  rows(p.nonTaxable);
  rows(p.deductions, -1);
  rows(p.reimbursements ?? []);
  rule();
  row(`Net reçu (${p.currency})`, p.net, true);
  rule();

  if (doc.y > doc.page.height - 200) doc.addPage();
  doc.x = left;
  doc.moveDown(1.5).font('Helvetica').fontSize(10).text('Fait en deux exemplaires, à ____________________, le ____ /____ /________', left, doc.y, { width });
  doc.moveDown(2);
  const y = doc.y;
  doc.font('Helvetica-Bold').text('L’employeur', left, y, { width: width / 2 });
  doc.text('Le (la) salarié(e)', left + width / 2, y, { width: width / 2 });
  doc.font('Helvetica').fontSize(9).fillColor(MUTED).text('Signature et cachet', left, y + 15, { width: width / 2 });
  doc.text(plain('Signature précédée de « reçu pour solde de tout compte »'), left + width / 2, y + 15, { width: width / 2 });
  doc.end();
  return done;
}
