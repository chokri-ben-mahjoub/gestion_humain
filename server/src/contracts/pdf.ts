import PDFDocument from 'pdfkit';
import { HttpError } from '../errors.js';
import { INK, LINE, MUTED, date, money, plain } from '../payroll/pdf.js';
import type { Settings } from '../payroll/settings.js';
import {
  DEFAULT_CONTRACT_SETTINGS, DEFAULT_TEMPLATES, fill, type Article, type ContractSettings, type Template, type Type,
} from './templates.js';

export interface ContractDocument {
  company: Settings['company'];
  currency: string;
  employee: { name: string; birthDate: string | null; nationalId: string | null; address: string | null; socialSecurity: string | null };
  type: Type;
  startDate: string;
  endDate: string | null;
  trialEnd: string | null;
  reason: 'surcroit' | 'remplacement' | 'saisonnier' | null;
  reasonDetail: string | null;
  jobTitle: string | null;
  salary: number | null;
  workplace: string | null;
  weeklyHours: number | null;
  clauses: string | null;
  annualLeaveDays: number;
}

/** Entrée en vigueur de la loi n° 2025-9 : CDD limité à trois motifs et sans essai, essai de six mois au plus. */
const LAW_DATE = '2025-05-23';

const REASONS: Record<NonNullable<ContractDocument['reason']>, string> = {
  surcroit: 'un surcroît temporaire d’activité',
  remplacement: 'le remplacement temporaire d’un salarié permanent absent ou dont le contrat est suspendu',
  saisonnier: 'des travaux saisonniers ou une activité qui, par nature, ne permet pas un contrat à durée indéterminée',
};

/** Information absente : à compléter à la main avant la signature. */
const BLANK = '........................';

/** Même jour, `count` mois plus tard ; le dernier jour du mois s'il n'existe pas. */
function monthsLater(day: string, count: number): string {
  const [year, month, dayOfMonth] = day.split('-').map(Number) as [number, number, number];
  const last = new Date(Date.UTC(year, month - 1 + count + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1 + count, Math.min(dayOfMonth, last))).toISOString().slice(0, 10);
}

/** Refuse d'établir un contrat contraire aux règles connues de la loi n° 2025-9. */
export function checkDocument(d: Pick<ContractDocument, 'type' | 'startDate' | 'endDate' | 'trialEnd' | 'reason'>): void {
  if ((d.type === 'cdd' || d.type === 'stage') && !d.endDate) {
    throw new HttpError(400, 'Un CDD ou un stage doit avoir une date de fin.');
  }
  if (d.startDate < LAW_DATE) return;
  if (d.type === 'cdd' && !d.reason) throw new HttpError(400, 'Indiquez d’abord le motif du CDD : la loi l’exige.');
  if (d.type === 'cdd' && d.trialEnd) {
    throw new HttpError(400, 'Un CDD ne peut plus comporter de période d’essai : retirez-la du contrat.');
  }
  if (d.type === 'cdi' && d.trialEnd && d.trialEnd >= monthsLater(d.startDate, 6)) {
    throw new HttpError(400, 'La période d’essai d’un contrat ne dépasse pas six mois.');
  }
}

/** Articles du contrat, d'après le modèle de son type. */
export function articles(d: ContractDocument, template: Template = DEFAULT_TEMPLATES[d.type]): Article[] {
  return fill(template, {
    nom: d.employee.name,
    entreprise: d.company.name,
    poste: d.jobTitle,
    periode: d.endDate ? `du ${date(d.startDate)} au ${date(d.endDate)}` : `à compter du ${date(d.startDate)}`,
    debut: date(d.startDate),
    fin: d.endDate && date(d.endDate),
    fin_essai: d.trialEnd && date(d.trialEnd),
    motif: d.reason && REASONS[d.reason],
    precisions: d.reasonDetail,
    lieu: d.workplace || d.company.address,
    heures: d.weeklyHours === null ? null : String(d.weeklyHours).replace('.', ','),
    salaire: `${d.salary === null ? BLANK : money(d.salary)} ${d.currency}`,
    conges: String(d.annualLeaveDays),
    clauses: d.clauses,
  }, BLANK);
}

export function renderContract(d: ContractDocument, settings: ContractSettings = DEFAULT_CONTRACT_SETTINGS): Promise<Buffer> {
  const template = settings.templates[d.type] ?? DEFAULT_TEMPLATES[d.type];
  const doc = new PDFDocument({ size: 'A4', margin: 56, bufferPages: true, info: { Title: `${template.title} - ${d.employee.name}` } });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;
  const body = (text: string) => {
    doc.font('Helvetica').fontSize(10.5).fillColor(INK).text(plain(text), left, doc.y, { width, align: 'justify', lineGap: 2.5 });
  };
  const roles = d.type === 'freelance' ? ['le client', 'le prestataire'] : d.type === 'stage' ? ['l’entreprise', 'le/la stagiaire'] : ['l’employeur', 'le/la salarié(e)'];

  doc.fillColor(INK).font('Helvetica-Bold').fontSize(17).text(plain(template.title), { width, align: 'center' });
  doc.moveDown(0.6).moveTo(left, doc.y).lineTo(left + width, doc.y).strokeColor(LINE).stroke();
  doc.moveDown(1);

  const { company: c, employee: e } = d;
  body('Entre les soussignés :');
  doc.moveDown(0.5);
  body(`${c.name || BLANK}, sise ${c.address || BLANK}, matricule fiscal ${c.taxId || BLANK}, affiliée à la CNSS sous le n° ${c.socialId || BLANK}, représentée par ${settings.signatory || BLANK} en qualité de ${settings.signatoryRole || BLANK}, ci-après « ${roles[0]} »,`);
  doc.moveDown(0.4);
  body(`et M./Mme ${e.name}, né(e) le ${e.birthDate ? date(e.birthDate) : BLANK}, titulaire de la CIN n° ${e.nationalId || BLANK}, demeurant à ${e.address || BLANK}${e.socialSecurity ? `, immatriculé(e) à la CNSS sous le n° ${e.socialSecurity}` : ''}, ci-après « ${roles[1]} »,`);
  doc.moveDown(0.4);
  body('il a été convenu ce qui suit.');

  articles(d, template).forEach(({ title, text }, i) => {
    // Un titre ne reste pas seul en bas de page.
    if (doc.y > doc.page.height - 120) doc.addPage();
    doc.moveDown(0.9).font('Helvetica-Bold').fontSize(10.5).fillColor(INK)
      .text(plain(`Article ${i + 1} - ${title}`), left, doc.y, { width });
    doc.moveDown(0.25);
    body(text);
  });

  // Les signatures restent ensemble.
  if (doc.y > doc.page.height - 200) doc.addPage();
  doc.moveDown(1.5);
  body(`Fait à ${settings.city || BLANK}, le ${BLANK}, en deux exemplaires, un pour chaque partie.`);
  doc.moveDown(1.5);
  const y = doc.y;
  const half = width / 2;
  roles.forEach((role, i) => {
    const x = left + i * half;
    const align = i ? 'right' as const : 'left' as const;
    doc.font('Helvetica-Bold').fontSize(10.5).fillColor(INK)
      .text(plain(role[0]!.toUpperCase() + role.slice(1)), x, y, { width: half, align });
    doc.font('Helvetica').fontSize(9).fillColor(MUTED)
      .text(plain(i ? 'Signature précédée de « lu et approuvé »' : 'Signature et cachet'), x, y + 16, { width: half, align });
  });

  const { start, count } = doc.bufferedPageRange();
  for (let i = start; i < start + count; i++) {
    doc.switchToPage(i);
    // Sous la marge basse, le texte créerait une nouvelle page.
    doc.page.margins.bottom = 0;
    doc.font('Helvetica').fontSize(8).fillColor(MUTED)
      .text(`${i + 1} / ${count}`, left, doc.page.height - 36, { width, align: 'center', lineBreak: false });
  }
  doc.end();
  return done;
}
