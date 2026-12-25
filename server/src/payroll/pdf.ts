import PDFDocument from 'pdfkit';
import type { Line, Payslip } from './compute.js';
import type { Settings } from './settings.js';

export interface Sheet {
  company: Settings['company'];
  employee: {
    matricule: string; name: string; jobTitle: string; department: string | null; hireDate: string;
    /** Absente des fiches validées avant la gestion des départs. */
    departureDate?: string | null;
    nationalId: string | null; socialSecurity: string | null;
  };
  payslip: Payslip;
}

// Les polices standard du PDF n'ont pas les espaces fines utilisées par le format français.
export const plain = (text: string) => text.replace(/[  ]/g, ' ').replace(/−/g, '-');
export const money = (value: number) => plain(new Intl.NumberFormat('fr-FR', {
  minimumFractionDigits: 3, maximumFractionDigits: 3,
}).format(value));
export const date = (day: string) => day.split('-').reverse().join('/');

export const INK = '#14281d';
export const MUTED = '#5f6b63';
export const LINE = '#d7ddd8';

export const renderPayslip = (sheet: Sheet, draft: boolean) => renderPayslips([sheet], draft);

/** Fiches d'un même mois dans un seul fichier, chacune sur sa page. */
export function renderPayslips(sheets: Sheet[], draft = false): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `Fiche de paie ${sheets[0]!.payslip.month}` } });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  sheets.forEach((sheet, i) => {
    if (i) doc.addPage();
    drawPayslip(doc, sheet, draft);
  });
  doc.end();
  return done;
}

function drawPayslip(doc: PDFKit.PDFDocument, { company, employee, payslip }: Sheet, draft: boolean): void {
  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;
  const rule = () => {
    doc.moveTo(left, doc.y).lineTo(left + width, doc.y).strokeColor(LINE).stroke();
    doc.y += 6;
  };
  const text = (value: string, x: number, y: number, options: PDFKit.Mixins.TextOptions = {}) => {
    doc.text(plain(value), x, y, options);
  };

  const month = new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${payslip.month}-01T00:00:00Z`));
  doc.fillColor(INK).font('Helvetica-Bold').fontSize(18).text('Fiche de paie', left, 48, { width, align: 'right' });
  doc.font('Helvetica').fontSize(11).fillColor(MUTED).text(plain(month), { width, align: 'right' });
  if (draft) doc.fillColor('#b91c1c').font('Helvetica-Bold').text('BROUILLON - non validée', { width, align: 'right' });

  doc.fillColor(INK).font('Helvetica-Bold').fontSize(13);
  text(company.name, left, 48, { width: width / 2 });
  doc.font('Helvetica').fontSize(9).fillColor(MUTED);
  for (const value of [
    company.address,
    company.taxId && `Matricule fiscal : ${company.taxId}`,
    company.socialId && `N° employeur CNSS : ${company.socialId}`,
  ]) {
    if (value) text(value, left, doc.y, { width: width / 2 });
  }

  doc.y = Math.max(doc.y, 110) + 14;
  rule();
  const top = doc.y;
  const column = (x: number, rows: [string, string | null][]) => {
    let y = top;
    for (const [label, value] of rows) {
      doc.font('Helvetica').fontSize(9).fillColor(MUTED);
      text(label, x, y, { width: 90 });
      doc.fillColor(INK);
      text(value || '-', x + 92, y, { width: width / 2 - 100 });
      y = doc.y + 3;
    }
    return y;
  };
  const first = column(left, [['Employé', employee.name], ['Matricule', employee.matricule], ['Poste', employee.jobTitle],
    ['Service', employee.department]]);
  const second = column(left + width / 2, [['Embauche', date(employee.hireDate)],
    ...(employee.departureDate ? [['Départ', date(employee.departureDate)] as [string, string]] : []), ['N° CIN', employee.nationalId],
    ['N° CNSS', employee.socialSecurity]]);
  doc.y = Math.max(first, second) + 6;
  rule();

  const row = (label: string, detail: string, value: string, bold = false) => {
    if (doc.y > doc.page.height - 90) doc.addPage();
    const y = doc.y;
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(10).fillColor(INK);
    text(label, left, y, { width: width - 240 });
    const next = doc.y;
    doc.fillColor(MUTED);
    text(detail, left + width - 232, y, { width: 110, align: 'right' });
    doc.fillColor(INK);
    text(value, left + width - 116, y, { width: 116, align: 'right' });
    doc.y = Math.max(next, y + 13) + 3;
  };
  const section = (title: string, lines: Line[], sign = 1) => {
    if (!lines.length) return;
    doc.y += 8;
    doc.font('Helvetica-Bold').fontSize(9).fillColor(MUTED);
    text(title.toUpperCase(), left, doc.y);
    doc.y += 3;
    rule();
    for (const l of lines) row(l.label, l.detail ?? '', money(sign * l.amount));
  };

  section('Rémunération', payslip.earnings);
  row('Salaire brut', '', money(payslip.gross), true);
  section('Cotisations salariales', payslip.contributions, -1);
  section('Impôts', payslip.taxes, -1);
  section('Primes non imposables', payslip.nonTaxable);
  section('Retenues', payslip.deductions, -1);
  section('Remboursement de frais', payslip.reimbursements ?? []);

  doc.y += 10;
  rule();
  doc.fontSize(14);
  row(`Net à payer (${payslip.currency})`, '', money(payslip.net), true);
  rule();

  section('Charges patronales (pour information)', payslip.employer);
  row('Coût total employeur', '', money(payslip.employerCost), true);

  const c = payslip.counts;
  const figure = (value: number) => String(Math.round(value * 100) / 100).replace('.', ',');
  doc.y += 12;
  doc.font('Helvetica').fontSize(9).fillColor(MUTED);
  text(`Jours travaillés : ${c.workedDays} · Absences : ${c.absentDays} · Sans solde : ${c.unpaidDays}`
    + ` · Retards : ${c.lateDays} · Heures supplémentaires : ${figure(c.overtimeHours)}`
    + ` · Heures de week-end : ${figure(c.weekendHours)}`
    // Absents des fiches validées avant la gestion des jours fériés.
    + (c.holidayDays ? ` · Jours fériés : ${c.holidayDays}` : ''), left, doc.y, { width });
}
