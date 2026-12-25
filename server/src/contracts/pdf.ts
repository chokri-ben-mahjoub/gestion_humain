import PDFDocument from 'pdfkit';
import { HttpError } from '../errors.js';
import { INK, LINE, MUTED, date, money, plain } from '../payroll/pdf.js';
import type { Settings } from '../payroll/settings.js';

export interface ContractDocument {
  company: Settings['company'];
  currency: string;
  employee: { name: string; birthDate: string | null; nationalId: string | null; address: string | null; socialSecurity: string | null };
  type: 'cdi' | 'cdd' | 'stage' | 'freelance';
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

const TITLES: Record<ContractDocument['type'], string> = {
  cdi: 'Contrat de travail à durée indéterminée',
  cdd: 'Contrat de travail à durée déterminée',
  stage: 'Convention de stage',
  freelance: 'Contrat de prestation de services',
};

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

/** Articles du contrat, séparés de la mise en page. */
export function articles(d: ContractDocument): { title: string; text: string }[] {
  const job = d.jobTitle || BLANK;
  const place = d.workplace || d.company.address || BLANK;
  const pay = d.salary === null ? `${BLANK} ${d.currency}` : `${money(d.salary)} ${d.currency}`;
  const hours = d.weeklyHours === null ? BLANK : String(d.weeklyHours).replace('.', ',');
  const period = d.endDate ? `du ${date(d.startDate)} au ${date(d.endDate)}` : `à compter du ${date(d.startDate)}`;
  const list: { title: string; text: string }[] = [];
  const add = (title: string, text: string) => { list.push({ title, text }); };
  const extra = () => { if (d.clauses) add('Clauses particulières', d.clauses); };

  if (d.type === 'stage') {
    add('Objet', `L’entreprise accueille le/la stagiaire au poste de ${job}, afin de compléter sa formation par une expérience pratique.`);
    add('Durée', `Le stage se déroule ${period}.`);
    add('Lieu et horaire', `Le stage a lieu à l’adresse suivante : ${place}. La présence est de ${hours} heures par semaine.`);
    add('Gratification', `Le/la stagiaire perçoit une gratification mensuelle de ${pay}.`);
    add('Encadrement et obligations', 'L’entreprise désigne un encadrant et confie au/à la stagiaire des tâches en rapport avec sa formation. Le/la stagiaire respecte le règlement intérieur, les consignes de sécurité et la confidentialité des informations dont il/elle a connaissance.');
    extra();
    return list;
  }
  if (d.type === 'freelance') {
    add('Objet', `Le client confie au prestataire, qui l’accepte, la mission suivante : ${job}.`);
    add('Durée', `La mission s’exécute ${period}.`);
    add('Rémunération', `Les honoraires sont fixés à ${pay} par mois, payés sur présentation d’une facture ou d’une note d’honoraires, sous déduction des retenues à la source applicables.`);
    add('Indépendance', 'Le prestataire organise librement son travail, sans lien de subordination. Il fait son affaire de ses obligations fiscales et sociales.');
    add('Confidentialité', 'Le prestataire garde confidentielles les informations dont il a connaissance pendant la mission, y compris après sa fin.');
    extra();
    return list;
  }

  add('Engagement', `L’employeur engage le/la salarié(e) en qualité de ${job}. Ce poste comprend les tâches habituelles de la fonction et celles qui s’y rattachent.`);
  if (d.type === 'cdd') {
    const why = d.reason ? REASONS[d.reason] : BLANK;
    add('Motif du recours au contrat à durée déterminée', `Le contrat est conclu pour ${why}. Précisions : ${d.reasonDetail || BLANK}.`);
    add('Durée', `Le contrat est conclu ${period}. Il prend fin de plein droit à son terme.`);
  } else {
    add('Durée', `Le contrat est conclu pour une durée indéterminée ${period}.`);
    if (d.trialEnd) {
      add('Période d’essai', `Le contrat ne devient définitif qu’après une période d’essai qui se termine le ${date(d.trialEnd)}. Elle peut être renouvelée une seule fois, pour la même durée, dans les conditions prévues par la loi. Pendant l’essai, chaque partie peut rompre le contrat en respectant le délai de prévenance légal.`);
    }
  }
  add('Lieu de travail', `Le travail s’exécute à l’adresse suivante : ${place}.`);
  add('Durée du travail', `La durée du travail est de ${hours} heures par semaine, selon l’horaire en vigueur dans l’entreprise.`);
  add('Rémunération', `Le/la salarié(e) perçoit un salaire mensuel brut de base de ${pay}, sous déduction des cotisations sociales et de l’impôt sur le revenu. Les primes et indemnités prévues par la loi et la convention collective applicable s’y ajoutent.`);
  add('Congés payés', `Le/la salarié(e) bénéficie de ${d.annualLeaveDays} jours de congé payé par année complète de travail, sans que ce droit soit inférieur au minimum légal ou conventionnel.`);
  add('Protection sociale', 'L’employeur déclare le/la salarié(e) à la Caisse nationale de sécurité sociale (CNSS) dès son entrée en fonction.');
  add('Obligations', 'Le/la salarié(e) respecte le règlement intérieur, les consignes de sécurité et la confidentialité des informations dont il/elle a connaissance dans son travail, y compris après la fin du contrat.');
  add('Fin du contrat', d.type === 'cdd'
    ? 'Avant son terme, le contrat ne peut être rompu que dans les cas prévus par la loi.'
    : 'Chaque partie peut mettre fin au contrat dans les conditions et avec le préavis prévus par la loi et la convention collective applicable.');
  extra();
  add('Textes applicables', 'Pour tout ce qui n’est pas prévu ici, les parties se réfèrent au Code du travail tunisien et à la convention collective applicable.');
  return list;
}

export function renderContract(d: ContractDocument): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: 56, bufferPages: true, info: { Title: `${TITLES[d.type]} - ${d.employee.name}` } });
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

  doc.fillColor(INK).font('Helvetica-Bold').fontSize(17).text(plain(TITLES[d.type]), { width, align: 'center' });
  doc.moveDown(0.6).moveTo(left, doc.y).lineTo(left + width, doc.y).strokeColor(LINE).stroke();
  doc.moveDown(1);

  const { company: c, employee: e } = d;
  body('Entre les soussignés :');
  doc.moveDown(0.5);
  body(`${c.name || BLANK}, sise ${c.address || BLANK}, matricule fiscal ${c.taxId || BLANK}, affiliée à la CNSS sous le n° ${c.socialId || BLANK}, représentée par ${BLANK} en qualité de ${BLANK}, ci-après « ${roles[0]} »,`);
  doc.moveDown(0.4);
  body(`et M./Mme ${e.name}, né(e) le ${e.birthDate ? date(e.birthDate) : BLANK}, titulaire de la CIN n° ${e.nationalId || BLANK}, demeurant à ${e.address || BLANK}${e.socialSecurity ? `, immatriculé(e) à la CNSS sous le n° ${e.socialSecurity}` : ''}, ci-après « ${roles[1]} »,`);
  doc.moveDown(0.4);
  body('il a été convenu ce qui suit.');

  articles(d).forEach(({ title, text }, i) => {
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
  body(`Fait à ${BLANK}, le ${BLANK}, en deux exemplaires, un pour chaque partie.`);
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
