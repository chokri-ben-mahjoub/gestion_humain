import PDFDocument from 'pdfkit';
import type { Line } from './compute.js';
import { date, INK, LINE, money, MUTED, plain, type Sheet } from './pdf.js';
import type { Settings } from './settings.js';

/** Trimestre « 2026-T1 » : ses trois mois, « 2026-01 » à « 2026-03 ». */
export function quarterMonths(quarter: string): [string, string, string] {
  const [year, n] = [quarter.slice(0, 4), Number(quarter.slice(-1))];
  return [1, 2, 3].map((i) => `${year}-${String((n - 1) * 3 + i).padStart(2, '0')}`) as [string, string, string];
}

export interface CnssLine {
  employeeId: string; matricule: string; name: string; nationalId: string | null; socialSecurity: string | null;
  /** Salaire brut déclaré pour chacun des trois mois ; vide sans fiche validée. */
  months: (number | null)[];
  total: number;
}

export interface CnssDeclaration {
  quarter: string;
  months: [string, string, string];
  company: Settings['company'];
  currency: string;
  lines: CnssLine[];
  totals: { months: number[]; salaries: number };
  /** Cotisations des fiches validées, par libellé : part salariale et part patronale. */
  contributions: { label: string; employee: number; employer: number; total: number }[];
  /** Fiches du trimestre encore à valider : absentes de la déclaration. */
  pending: { employeeId: string; name: string; month: string }[];
}

const round = (value: number) => Math.round((value + Number.EPSILON) * 1000) / 1000;

/** Déclaration des salaires du trimestre, faite des seules fiches validées : leurs montants ne changent plus. */
export function buildDeclaration(
  quarter: string, company: Settings['company'], currency: string,
  validated: { employeeId: string; month: string; sheet: Sheet }[],
  pending: CnssDeclaration['pending'],
): CnssDeclaration {
  const months = quarterMonths(quarter);
  const lines = new Map<string, CnssLine>();
  const contributions = new Map<string, { employee: number; employer: number }>();
  const add = (list: Line[], part: 'employee' | 'employer') => {
    for (const l of list) {
      const sum = contributions.get(l.label) ?? { employee: 0, employer: 0 };
      sum[part] += l.amount;
      contributions.set(l.label, sum);
    }
  };
  for (const { employeeId, month, sheet } of validated) {
    const { employee, payslip } = sheet;
    // Les données de la fiche la plus récente l'emportent : un numéro CNSS ajouté en cours de trimestre compte.
    const line = lines.get(employeeId) ?? {
      employeeId, matricule: employee.matricule, name: employee.name, nationalId: null, socialSecurity: null,
      months: [null, null, null], total: 0,
    };
    line.nationalId = employee.nationalId || line.nationalId;
    line.socialSecurity = employee.socialSecurity || line.socialSecurity;
    line.months[months.indexOf(month as never)] = payslip.gross;
    line.total = round(line.total + payslip.gross);
    lines.set(employeeId, line);
    add(payslip.contributions, 'employee');
    add(payslip.employer, 'employer');
  }
  const list = [...lines.values()].sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  return {
    quarter, months, company, currency,
    lines: list,
    totals: {
      months: months.map((_, i) => round(list.reduce((s, l) => s + (l.months[i] ?? 0), 0))),
      salaries: round(list.reduce((s, l) => s + l.total, 0)),
    },
    contributions: [...contributions].map(([label, c]) => ({
      label, employee: round(c.employee), employer: round(c.employer), total: round(c.employee + c.employer),
    })),
    pending,
  };
}

const monthLabel = (month: string) => plain(new Intl.DateTimeFormat('fr-FR', { month: 'long', timeZone: 'UTC' })
  .format(new Date(`${month}-01T00:00:00Z`)));

/** État des salaires du trimestre, à joindre à la déclaration ou à recopier sur le portail de la CNSS. */
export function renderDeclaration(d: CnssDeclaration): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 36, info: { Title: `Déclaration CNSS ${d.quarter}` } });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;
  const bottom = doc.page.height - doc.page.margins.bottom;
  const text = (value: string, x: number, y: number, options: PDFKit.Mixins.TextOptions = {}) => {
    doc.text(plain(value), x, y, { lineBreak: false, ellipsis: true, ...options });
  };
  const rule = () => {
    doc.moveTo(left, doc.y).lineTo(left + width, doc.y).strokeColor(LINE).stroke();
    doc.y += 4;
  };

  doc.fillColor(INK).font('Helvetica-Bold').fontSize(16);
  text('Déclaration trimestrielle des salaires - CNSS', left, 36, { width, align: 'right' });
  doc.font('Helvetica').fontSize(10).fillColor(MUTED);
  text(`${d.quarter.slice(-1)}e trimestre ${d.quarter.slice(0, 4)} : ${d.months.map(monthLabel).join(', ')}`, left, 58, { width, align: 'right' });
  doc.fillColor(INK).font('Helvetica-Bold').fontSize(12);
  text(d.company.name, left, 36, { width: width / 2 });
  doc.font('Helvetica').fontSize(9).fillColor(MUTED);
  let y = 52;
  for (const value of [d.company.address, `N° employeur CNSS : ${d.company.socialId || 'à renseigner'}`,
    d.company.taxId && `Matricule fiscal : ${d.company.taxId}`]) {
    if (!value) continue;
    text(value, left, y, { width: width / 2 });
    y += 12;
  }
  doc.y = Math.max(y, 84) + 8;

  // N°, N° CNSS, nom, CIN, trois mois, total.
  const widths = [28, 92, 0, 78, 92, 92, 92, 100];
  widths[2] = width - widths.reduce((s, w) => s + w, 0);
  const xs = widths.map((_, i) => left + widths.slice(0, i).reduce((s, w) => s + w, 0));
  const right = new Set([4, 5, 6, 7]);
  const row = (cells: string[], bold = false) => {
    if (doc.y > bottom - 40) {
      doc.addPage();
      doc.y = doc.page.margins.top;
      header();
    }
    const top = doc.y;
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).fillColor(INK);
    cells.forEach((value, i) => text(value, xs[i]! + 2, top, { width: widths[i]! - 4, align: right.has(i) ? 'right' : 'left' }));
    doc.y = top + 15;
  };
  const header = () => {
    doc.font('Helvetica-Bold').fontSize(8).fillColor(MUTED);
    const top = doc.y;
    ['N°', 'N° CNSS', 'Nom et prénom', 'N° CIN', ...d.months.map(monthLabel), `Total (${d.currency})`]
      .forEach((value, i) => text(value.toUpperCase(), xs[i]! + 2, top, { width: widths[i]! - 4, align: right.has(i) ? 'right' : 'left' }));
    doc.y = top + 14;
    rule();
  };
  header();
  const amount = (value: number | null) => (value === null ? '-' : money(value));
  d.lines.forEach((l, i) => row([String(i + 1), l.socialSecurity ?? 'à renseigner', l.name, l.nationalId ?? '-',
    ...l.months.map(amount), money(l.total)]));
  rule();
  row(['', '', `${d.lines.length} assuré(s)`, '', ...d.totals.months.map(money), money(d.totals.salaries)], true);

  doc.y += 14;
  if (doc.y > bottom - 40 - 15 * (d.contributions.length + 2)) {
    doc.addPage();
    doc.y = doc.page.margins.top;
  }
  doc.font('Helvetica-Bold').fontSize(9).fillColor(MUTED);
  text('COTISATIONS DU TRIMESTRE', left, doc.y);
  doc.y += 14;
  const cx = [left, left + 260, left + 380, left + 500];
  const cells = (values: string[], bold = false) => {
    const top = doc.y;
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).fillColor(bold ? INK : MUTED);
    values.forEach((value, i) => text(value, cx[i]!, top, { width: i ? 116 : 250, align: i ? 'right' : 'left' }));
    doc.y = top + 15;
  };
  cells(['', 'Part salariale', 'Part patronale', 'Total']);
  for (const c of d.contributions) cells([c.label, money(c.employee), money(c.employer), money(c.total)], true);

  doc.y += 10;
  doc.font('Helvetica').fontSize(8).fillColor(MUTED);
  text(`Établie le ${date(new Date().toISOString().slice(0, 10))} à partir des fiches de paie validées.`
    + (d.pending.length ? ` ${d.pending.length} fiche(s) du trimestre restent à valider et n'y figurent pas.` : ''), left, doc.y, { width });

  doc.end();
  return done;
}
