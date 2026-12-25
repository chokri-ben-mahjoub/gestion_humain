import type pg from 'pg';
import { z } from 'zod';

const rate = z.coerce.number('Taux invalide.').min(0, 'Taux invalide.').max(100, 'Un taux ne dépasse pas 100 %.');
const amount = z.coerce.number('Montant invalide.').min(0, 'Montant invalide.').max(1_000_000_000);
const text = z.string().trim().max(120);

export const settingsSchema = z.object({
  company: z.object({ name: text, address: text, taxId: text, socialId: text }),
  currency: z.string().trim().min(1, 'Devise requise.').max(6),
  /** Base du salaire journalier et horaire. */
  monthlyDays: z.coerce.number().min(1, 'Jours par mois invalides.').max(31),
  monthlyHours: z.coerce.number().min(1, 'Heures par mois invalides.').max(300),
  dailyHours: z.coerce.number().min(1, 'Heures par jour invalides.').max(24),
  breakMinutes: z.coerce.number().int().min(0).max(240),
  /** En dessous, le dépassement d'une journée n'est pas compté. */
  overtimeMinMinutes: z.coerce.number().int().min(0).max(240),
  /** Coefficients : 1,75 = heure majorée de 75 %. */
  overtimeRate: z.coerce.number().min(0).max(5),
  /** Vrai : seules les heures supplémentaires validées sont payées, et non les dépassements relevés par les présences. */
  overtimeApproval: z.boolean().default(false),
  weekendRate: z.coerce.number().min(0).max(5),
  /** S'ajoute au salaire du mois, qui paie déjà le jour férié : 1 = journée payée double. */
  holidayRate: z.coerce.number().min(0).max(5).default(1),
  lateDeduction: amount,
  /** Indemnité de licenciement proposée : jours de salaire par mois de service, et plafond en mois de salaire. */
  severanceDaysPerMonth: z.coerce.number('Valeur invalide.').min(0, 'Valeur invalide.').max(31).default(1),
  severanceCapMonths: z.coerce.number('Valeur invalide.').min(0, 'Valeur invalide.').max(60).default(3),
  contributions: z.array(z.object({
    label: text.min(1, 'Nom de cotisation requis.'), employeeRate: rate, employerRate: rate,
  })).max(15),
  tax: z.object({
    professionalRate: rate,
    professionalCap: amount,
    headOfFamily: amount,
    perChild: amount,
    maxChildren: z.coerce.number().int().min(0).max(30),
    solidarityRate: rate,
    /** Taux des mois à partir de janvier 2027 (loi n° 2026-22). */
    solidarityRate2027: rate.default(1),
    /** Barème annuel : chaque taux s'applique jusqu'à `upTo` ; la dernière tranche n'a pas de plafond. */
    brackets: z.array(z.object({ upTo: amount.nullable(), rate })).min(1, 'Barème requis.').max(15)
      .refine((list) => list.every((b, i) => (i === list.length - 1
        ? b.upTo === null
        : b.upTo !== null && b.upTo > (list[i - 1]?.upTo ?? 0))),
      'Tranches : plafonds croissants, et la dernière sans plafond.'),
  }),
});

export type Settings = z.infer<typeof settingsSchema>;

/** Valeurs de départ (Tunisie, secteur privé, 2026) : à vérifier puis ajuster dans les paramètres. */
export const DEFAULT_SETTINGS: Settings = {
  company: { name: 'Mon entreprise', address: '', taxId: '', socialId: '' },
  currency: 'DT',
  monthlyDays: 22,
  monthlyHours: 173.33,
  dailyHours: 8,
  breakMinutes: 60,
  overtimeMinMinutes: 15,
  overtimeRate: 1.75,
  overtimeApproval: false,
  weekendRate: 2,
  holidayRate: 1,
  lateDeduction: 0,
  severanceDaysPerMonth: 1,
  severanceCapMonths: 3,
  contributions: [{ label: 'CNSS', employeeRate: 9.68, employerRate: 17.07 }],
  tax: {
    professionalRate: 10,
    professionalCap: 2000,
    headOfFamily: 300,
    perChild: 100,
    maxChildren: 4,
    solidarityRate: 0.5,
    solidarityRate2027: 1,
    brackets: [
      { upTo: 5000, rate: 0 }, { upTo: 10000, rate: 15 }, { upTo: 20000, rate: 25 }, { upTo: 30000, rate: 30 },
      { upTo: 40000, rate: 33 }, { upTo: 50000, rate: 36 }, { upTo: 70000, rate: 38 }, { upTo: null, rate: 40 },
    ],
  },
};

export async function loadSettings(db: pg.Pool | pg.PoolClient): Promise<Settings> {
  const { rows } = await db.query<{ data: Settings }>('SELECT data FROM payroll_settings');
  // Des paramètres enregistrés avant l'ajout d'un réglage prennent sa valeur de départ.
  const saved = rows[0]?.data;
  return { ...DEFAULT_SETTINGS, ...saved, tax: { ...DEFAULT_SETTINGS.tax, ...saved?.tax } };
}
