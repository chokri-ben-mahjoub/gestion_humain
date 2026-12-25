import { sheet, type Column } from '../excel.js';
import type { Line } from './compute.js';
import type { Sheet } from './pdf.js';

export interface Entry { account: string; label: string; debit: number | null; credit: number | null }

const round = (value: number) => Math.round((value + Number.EPSILON) * 1000) / 1000;
const sum = (lines: Line[] = []) => round(lines.reduce((s, l) => s + l.amount, 0));
const TO_ASSIGN = 'À affecter';

/** Écriture de paie du mois, équilibrée. Les comptes sont une proposition : le comptable les adapte à son plan. */
export function buildEntries(sheets: Sheet[]): Entry[] {
  const of = (value: (p: Sheet['payslip']) => number) => round(sheets.reduce((s, x) => s + value(x.payslip), 0));
  const repaid = (p: Sheet['payslip']) => p.repayments.reduce((s, r) => s + r.amount, 0);
  const entries: Entry[] = [];
  const add = (account: string, label: string, side: 'debit' | 'credit', amount: number) => {
    if (!amount) return;
    // Un montant négatif passe de l'autre côté.
    const debit = (side === 'debit') === (amount > 0);
    entries.push({ account, label, debit: debit ? Math.abs(amount) : null, credit: debit ? null : Math.abs(amount) });
  };
  add('640', 'Salaires bruts', 'debit', of((p) => p.gross));
  add('640', 'Primes non imposables', 'debit', of((p) => sum(p.nonTaxable)));
  add(TO_ASSIGN, 'Frais remboursés au personnel', 'debit', of((p) => sum(p.reimbursements)));
  add('647', 'Charges sociales patronales', 'debit', of((p) => sum(p.employer)));
  add('453', 'Cotisations sociales salariales', 'credit', of((p) => sum(p.contributions)));
  add('453', 'Cotisations sociales patronales', 'credit', of((p) => sum(p.employer)));
  add('432', 'IRPP et contribution de solidarité retenus', 'credit', of((p) => sum(p.taxes)));
  add('421', 'Avances et prêts remboursés', 'credit', of(repaid));
  add(TO_ASSIGN, 'Autres retenues', 'credit', of((p) => sum(p.deductions) - repaid(p)));
  add('425', 'Net à payer au personnel', 'credit', of((p) => p.net));
  return entries;
}

/** Classeur remis au comptable, fait des seules fiches validées ; les autres sont nommées à part. */
export function accountingSheets(sheets: Sheet[], pending: { matricule: string; name: string; state: string }[]) {
  const currency = sheets[0]!.payslip.currency;
  const labels = (pick: (s: Sheet) => Line[]) => [...new Set(sheets.flatMap((s) => pick(s).map((l) => l.label)))];
  const money = <T>(title: string, value: (row: T) => number | null): Column<T> =>
    ({ title: `${title} (${currency})`, width: 16, kind: 'money', value });
  const each = (pick: (s: Sheet) => Line[], suffix: string) => labels(pick)
    .map((label) => money<Sheet>(`${label}${suffix}`, (s) => sum(pick(s).filter((l) => l.label === label))));
  return [
    sheet<Sheet>('Livre de paie', [
      { title: 'Matricule', width: 12, value: (s) => s.employee.matricule },
      { title: 'Employé', width: 26, value: (s) => s.employee.name },
      { title: 'N° CIN', width: 12, value: (s) => s.employee.nationalId },
      { title: 'N° CNSS', width: 16, value: (s) => s.employee.socialSecurity },
      { title: 'Poste', width: 24, value: (s) => s.employee.jobTitle },
      money('Salaire de base', (s) => s.payslip.base),
      money('Brut', (s) => s.payslip.gross),
      ...each((s) => s.payslip.contributions, ' salarié'),
      ...each((s) => s.payslip.taxes, ''),
      money('Primes non imposables', (s) => sum(s.payslip.nonTaxable)),
      money('Retenues', (s) => sum(s.payslip.deductions)),
      money('Frais remboursés', (s) => sum(s.payslip.reimbursements)),
      money('Net à payer', (s) => s.payslip.net),
      ...each((s) => s.payslip.employer, ' employeur'),
      money('Coût employeur', (s) => s.payslip.employerCost),
    ], sheets, true),
    sheet<Entry>('Écritures proposées', [
      { title: 'Compte', width: 14, value: (e) => e.account },
      { title: 'Libellé', width: 44, value: (e) => e.label },
      money('Débit', (e) => e.debit),
      money('Crédit', (e) => e.credit),
    ], buildEntries(sheets), true),
    ...(pending.length ? [sheet<(typeof pending)[number]>('Fiches non incluses', [
      { title: 'Matricule', width: 12, value: (p) => p.matricule },
      { title: 'Employé', width: 28, value: (p) => p.name },
      { title: 'État', width: 20, value: (p) => p.state },
    ], pending)] : []),
  ];
}
