import PDFDocument from 'pdfkit';
import { INK, LINE, MUTED, date, money, plain } from '../payroll/pdf.js';
import type { Settings } from '../payroll/settings.js';

export type DocumentType = 'attestation_travail' | 'attestation_salaire' | 'certificat_travail';

/** Tout ce qui figure sur le document, copié à l'approbation. */
export interface AdminDocument {
  type: DocumentType;
  reference: string;
  issuedOn: string;
  company: Settings['company'];
  currency: string;
  employee: {
    name: string; matricule: string; jobTitle: string; nationalId: string | null; socialSecurity: string | null;
    hireDate: string; departureDate: string | null;
  };
  contract: { type: 'cdi' | 'cdd' | 'stage' | 'freelance'; endDate: string | null };
  signatory: { name: string; jobTitle: string };
  /** Pour l'attestation de salaire seulement. */
  salary?: { gross: number; payslips: { month: string; gross: number; net: number }[] };
}

const TITLES: Record<DocumentType, string> = {
  attestation_travail: 'Attestation de travail',
  attestation_salaire: 'Attestation de salaire',
  certificat_travail: 'Certificat de travail',
};

/** Phrases du document, séparées de la mise en page. */
export function paragraphs(d: AdminDocument): string[] {
  const { employee: e, contract: c, company } = d;
  const from = [company.name, company.address && `sise ${company.address}`,
    company.taxId && `matricule fiscal ${company.taxId}`].filter(Boolean).join(', ');
  const who = [`M./Mme ${e.name}`, `matricule ${e.matricule}`, e.nationalId && `titulaire de la CIN n° ${e.nationalId}`,
    e.socialSecurity && `immatriculé(e) à la CNSS sous le n° ${e.socialSecurity}`].filter(Boolean).join(', ');
  const start = `Nous soussignés, ${from}, attestons que ${who},`;

  if (d.type === 'certificat_travail') {
    const activity = c.type === 'stage' ? 'a effectué un stage au sein de notre entreprise'
      : c.type === 'freelance' ? 'a collaboré avec notre entreprise en qualité d’indépendant(e)'
        : 'a été employé(e) au sein de notre entreprise';
    return [
      `${start} ${activity} du ${date(e.hireDate)} au ${date(e.departureDate!)}, en dernier lieu au poste de ${e.jobTitle}.`,
      'Ce certificat est délivré à l’intéressé(e) pour servir et valoir ce que de droit.',
    ];
  }
  const activity = c.type === 'stage' ? 'effectue un stage au sein de notre entreprise'
    : c.type === 'freelance' ? 'collabore avec notre entreprise en qualité d’indépendant(e)'
      : 'est employé(e) au sein de notre entreprise';
  const terms = c.type === 'cdi' ? ', dans le cadre d’un contrat à durée indéterminée'
    : c.type === 'cdd' ? ', dans le cadre d’un contrat à durée déterminée' : '';
  const end = c.endDate ? ` (terme prévu le ${date(c.endDate)})` : '';
  const text = [`${start} ${activity} depuis le ${date(e.hireDate)}, au poste de ${e.jobTitle}${terms}${end}.`];
  if (d.salary) {
    text.push(`Sa rémunération mensuelle brute de base s’élève à ${money(d.salary.gross)} ${d.currency}.`);
  }
  text.push('Cette attestation est délivrée à l’intéressé(e), à sa demande, pour servir et valoir ce que de droit.');
  return text;
}

export function renderDocument(d: AdminDocument): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: 64, info: { Title: `${TITLES[d.type]} ${d.reference}` } });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;

  doc.fillColor(INK).font('Helvetica-Bold').fontSize(14).text(plain(d.company.name), left, 64, { width });
  doc.font('Helvetica').fontSize(9).fillColor(MUTED);
  for (const value of [d.company.address, d.company.taxId && `Matricule fiscal : ${d.company.taxId}`,
    d.company.socialId && `N° employeur CNSS : ${d.company.socialId}`]) {
    if (value) doc.text(plain(value), { width });
  }
  doc.moveDown(0.8).moveTo(left, doc.y).lineTo(left + width, doc.y).strokeColor(LINE).stroke();
  doc.moveDown(0.8).text(`Réf. ${d.reference}`, { width, align: 'right' });

  doc.moveDown(4).fillColor(INK).font('Helvetica-Bold').fontSize(20).text(TITLES[d.type], { width, align: 'center' });
  doc.moveDown(2).font('Helvetica').fontSize(11.5);
  const [closing, ...body] = paragraphs(d).reverse();
  for (const p of body.reverse()) doc.text(plain(p), { width, align: 'justify', lineGap: 5 }).moveDown(1);

  if (d.salary?.payslips.length) {
    doc.text(plain('Dernières fiches de paie établies :'), { width }).moveDown(0.5);
    const month = new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const row = (cells: [string, string, string], bold = false) => {
      const y = doc.y;
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(10);
      doc.text(plain(cells[0]), left, y, { width: width - 260 });
      doc.text(plain(cells[1]), left + width - 260, y, { width: 125, align: 'right' });
      doc.text(plain(cells[2]), left + width - 125, y, { width: 125, align: 'right' });
      doc.moveDown(0.4).moveTo(left, doc.y).lineTo(left + width, doc.y).strokeColor(LINE).stroke();
      doc.y += 5;
    };
    row(['Mois', `Brut (${d.currency})`, `Net payé (${d.currency})`], true);
    for (const p of d.salary.payslips) {
      row([month.format(new Date(`${p.month}-01T00:00:00Z`)), money(p.gross), money(p.net)]);
    }
    doc.x = left;
    doc.moveDown(1).font('Helvetica').fontSize(11.5);
  }
  doc.text(plain(closing!), { width, align: 'justify', lineGap: 5 });

  doc.moveDown(3).text(`Fait le ${date(d.issuedOn)}`, { width, align: 'right' });
  doc.moveDown(0.5).font('Helvetica-Bold').text(plain(d.signatory.name), { width, align: 'right' });
  doc.font('Helvetica').fontSize(10).fillColor(MUTED).text(plain(d.signatory.jobTitle), { width, align: 'right' });
  doc.text('Signature et cachet', { width, align: 'right' });

  doc.end();
  return done;
}
