import type pg from 'pg';
import { z } from 'zod';

export type Type = 'cdi' | 'cdd' | 'stage' | 'freelance';
export interface Article { title: string; text: string }
export interface Template { title: string; articles: Article[] }

/** Mots remplacés dans un modèle, écrits entre accolades : {poste}. */
export const VARIABLES = ['nom', 'entreprise', 'poste', 'periode', 'debut', 'fin', 'fin_essai', 'motif', 'precisions', 'lieu',
  'heures', 'salaire', 'conges', 'clauses'] as const;
export type Variable = (typeof VARIABLES)[number];

/** Articles absents du contrat quand il n'a ni essai, ni clause ; ajoutés à la fin si le modèle les a oubliés. */
export const OPTIONAL: Partial<Record<Variable, Article>> = {
  fin_essai: { title: 'Période d’essai', text: 'Le contrat ne devient définitif qu’après une période d’essai qui se termine le {fin_essai}. Elle peut être renouvelée une seule fois, pour la même durée, dans les conditions prévues par la loi. Pendant l’essai, chaque partie peut rompre le contrat en respectant le délai de prévenance légal.' },
  clauses: { title: 'Clauses particulières', text: '{clauses}' },
};

const engagement = { title: 'Engagement', text: 'L’employeur engage le/la salarié(e) en qualité de {poste}. Ce poste comprend les tâches habituelles de la fonction et celles qui s’y rattachent.' };
const conditions = [
  { title: 'Lieu de travail', text: 'Le travail s’exécute à l’adresse suivante : {lieu}.' },
  { title: 'Durée du travail', text: 'La durée du travail est de {heures} heures par semaine, selon l’horaire en vigueur dans l’entreprise.' },
  { title: 'Rémunération', text: 'Le/la salarié(e) perçoit un salaire mensuel brut de base de {salaire}, sous déduction des cotisations sociales et de l’impôt sur le revenu. Les primes et indemnités prévues par la loi et la convention collective applicable s’y ajoutent.' },
  { title: 'Congés payés', text: 'Le/la salarié(e) bénéficie de {conges} jours de congé payé par année complète de travail, sans que ce droit soit inférieur au minimum légal ou conventionnel.' },
  { title: 'Protection sociale', text: 'L’employeur déclare le/la salarié(e) à la Caisse nationale de sécurité sociale (CNSS) dès son entrée en fonction.' },
  { title: 'Obligations', text: 'Le/la salarié(e) respecte le règlement intérieur, les consignes de sécurité et la confidentialité des informations dont il/elle a connaissance dans son travail, y compris après la fin du contrat.' },
];
const law = { title: 'Textes applicables', text: 'Pour tout ce qui n’est pas prévu ici, les parties se réfèrent au Code du travail tunisien et à la convention collective applicable.' };

/** Modèles d'origine, à faire relire par un juriste. */
export const DEFAULT_TEMPLATES: Record<Type, Template> = {
  cdi: {
    title: 'Contrat de travail à durée indéterminée',
    articles: [
      engagement,
      { title: 'Durée', text: 'Le contrat est conclu pour une durée indéterminée à compter du {debut}.' },
      OPTIONAL.fin_essai!,
      ...conditions,
      { title: 'Fin du contrat', text: 'Chaque partie peut mettre fin au contrat dans les conditions et avec le préavis prévus par la loi et la convention collective applicable.' },
      OPTIONAL.clauses!,
      law,
    ],
  },
  cdd: {
    title: 'Contrat de travail à durée déterminée',
    articles: [
      engagement,
      { title: 'Motif du recours au contrat à durée déterminée', text: 'Le contrat est conclu pour {motif}. Précisions : {precisions}.' },
      { title: 'Durée', text: 'Le contrat est conclu {periode}. Il prend fin de plein droit à son terme.' },
      ...conditions,
      { title: 'Fin du contrat', text: 'Avant son terme, le contrat ne peut être rompu que dans les cas prévus par la loi.' },
      OPTIONAL.clauses!,
      law,
    ],
  },
  stage: {
    title: 'Convention de stage',
    articles: [
      { title: 'Objet', text: 'L’entreprise accueille le/la stagiaire au poste de {poste}, afin de compléter sa formation par une expérience pratique.' },
      { title: 'Durée', text: 'Le stage se déroule {periode}.' },
      { title: 'Lieu et horaire', text: 'Le stage a lieu à l’adresse suivante : {lieu}. La présence est de {heures} heures par semaine.' },
      { title: 'Gratification', text: 'Le/la stagiaire perçoit une gratification mensuelle de {salaire}.' },
      { title: 'Encadrement et obligations', text: 'L’entreprise désigne un encadrant et confie au/à la stagiaire des tâches en rapport avec sa formation. Le/la stagiaire respecte le règlement intérieur, les consignes de sécurité et la confidentialité des informations dont il/elle a connaissance.' },
      OPTIONAL.clauses!,
    ],
  },
  freelance: {
    title: 'Contrat de prestation de services',
    articles: [
      { title: 'Objet', text: 'Le client confie au prestataire, qui l’accepte, la mission suivante : {poste}.' },
      { title: 'Durée', text: 'La mission s’exécute {periode}.' },
      { title: 'Rémunération', text: 'Les honoraires sont fixés à {salaire} par mois, payés sur présentation d’une facture ou d’une note d’honoraires, sous déduction des retenues à la source applicables.' },
      { title: 'Indépendance', text: 'Le prestataire organise librement son travail, sans lien de subordination. Il fait son affaire de ses obligations fiscales et sociales.' },
      { title: 'Confidentialité', text: 'Le prestataire garde confidentielles les informations dont il a connaissance pendant la mission, y compris après sa fin.' },
      OPTIONAL.clauses!,
    ],
  },
};

const words = (text: string) => [...text.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]!);
const latin = (max: number) => z.string().trim().max(max, 'Texte trop long.')
  .refine((v) => !/[\u0590-\u08ff\ufb1d-\ufeff]/.test(v), { message: 'Le PDF ne peut pas afficher l’arabe : écrivez le contrat en français.' });

const template = z.object({
  title: latin(120).min(1, 'Titre requis.'),
  articles: z.array(z.object({
    title: latin(120).min(1, 'Titre requis.'),
    text: latin(3000).min(1, 'Texte requis.')
      .refine((v) => words(v).every((w) => (VARIABLES as readonly string[]).includes(w)) && !/[{}]/.test(v.replace(/\{[^{}]*\}/g, '')),
        { message: 'Un mot entre accolades n’est pas reconnu : utilisez ceux de la liste.' }),
  })).min(1, 'Un contrat a au moins un article.').max(40),
});
const uses = (t: Template, ...any: Variable[]) => t.articles.some((a) => words(a.text).some((w) => (any as string[]).includes(w)));

export const contractSettingsSchema = z.object({
  /** Personne qui signe pour l'entreprise. */
  signatory: latin(120), signatoryRole: latin(120), city: latin(120),
  /** Vide : modèle d'origine. */
  templates: z.object({
    cdi: template.nullable(),
    cdd: template.refine((t) => uses(t, 'motif') && uses(t, 'periode', 'fin'),
      { message: 'Le modèle de CDD doit contenir {motif}, et {periode} ou {fin} : la loi l’exige.' }).nullable(),
    stage: template.nullable(),
    freelance: template.nullable(),
  }),
});
export type ContractSettings = z.infer<typeof contractSettingsSchema>;

export const DEFAULT_CONTRACT_SETTINGS: ContractSettings = {
  signatory: '', signatoryRole: '', city: '', templates: { cdi: null, cdd: null, stage: null, freelance: null },
};

export async function loadContractSettings(db: pg.Pool): Promise<ContractSettings> {
  const { rows } = await db.query<{ data: ContractSettings }>('SELECT data FROM contract_settings');
  return rows[0]?.data ?? DEFAULT_CONTRACT_SETTINGS;
}

/** Articles du modèle avec les valeurs du contrat ; une valeur absente laisse des pointillés. */
export function fill({ articles }: Template, values: Record<Variable, string | null>, blank: string): Article[] {
  const missing = (Object.keys(OPTIONAL) as Variable[])
    .filter((name) => values[name] && !articles.some((a) => words(a.text).includes(name))).map((name) => OPTIONAL[name]!);
  return [...articles, ...missing]
    .filter((a) => words(a.text).every((w) => !(w in OPTIONAL) || values[w as Variable]))
    .map((a) => ({
      title: a.title,
      text: a.text.replace(/\{([^{}]*)\}/g, (_, w: Variable) => values[w] || blank),
    }));
}
