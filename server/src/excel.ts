import type { Response } from 'express';
import writeExcelFile, { type Cell, type Sheet } from 'write-excel-file/node';

type Kind = 'text' | 'date' | 'number' | 'money';
type Value = string | number | null | undefined;

/** Colonne d'une feuille ; une date s'écrit AAAA-MM-JJ. */
export interface Column<T> { title: string; width: number; kind?: Kind; value: (row: T) => Value }

const FORMATS = { date: 'dd/mm/yyyy', money: '#,##0.000' } as const;

function cell(value: Value, kind: Kind): Cell {
  if (value === null || value === undefined || value === '') return null;
  if (kind === 'date') return { value: new Date(`${value}T00:00:00Z`), type: Date, format: FORMATS.date };
  if (kind === 'money') return { value: Number(value), type: Number, format: FORMATS.money };
  if (kind === 'number') return { value: Number(value), type: Number };
  // Toujours du texte, jamais une formule. Les caractères de contrôle rendraient le fichier illisible.
  // eslint-disable-next-line no-control-regex
  return { value: String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, ''), type: String };
}

/** Feuille avec en-tête figé et filtres. `total` ajoute la somme des colonnes de montants. */
export function sheet<T>(name: string, columns: Column<T>[], rows: T[], total = false): Sheet<never> {
  const data = [
    columns.map((c) => ({ value: c.title, type: String, fontWeight: 'bold' as const, backgroundColor: '#DDEBE4', wrap: true })),
    ...rows.map((row) => columns.map((c) => cell(c.value(row), c.kind ?? 'text'))),
  ];
  if (total && rows.length) {
    data.push(columns.map((c, i) => {
      if (i === 0) return { value: 'Total', type: String, fontWeight: 'bold' as const };
      if (c.kind !== 'money') return null;
      const sum = rows.reduce((s, row) => s + Number(c.value(row) ?? 0), 0);
      return { value: Math.round(sum * 1000) / 1000, type: Number, format: FORMATS.money, fontWeight: 'bold' as const };
    }));
  }
  return {
    sheet: name, data, columns: columns.map((c) => ({ width: c.width })), stickyRowsCount: 1, orientation: 'landscape',
    // Le total reste en dehors du filtre et du tri.
    ...(rows.length && { autoFilter: { from: { row: 1, column: 1 }, to: { row: rows.length + 1, column: columns.length } } }),
  };
}

export async function sendExcel(res: Response, filename: string, sheets: Sheet<never>[]): Promise<void> {
  const file = await writeExcelFile(sheets).toBuffer();
  res.attachment(filename).type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(file);
}

// Libellés des fichiers, en français comme les PDF.
export const ROLES: Record<string, string> = { admin_rh: 'Administrateur RH', manager: 'Manager', employe: 'Employé' };
export const CONTRACTS: Record<string, string> = { cdi: 'CDI', cdd: 'CDD', stage: 'Stage', freelance: 'Freelance' };
export const MARITAL: Record<string, string> = { celibataire: 'Célibataire', marie: 'Marié(e)', divorce: 'Divorcé(e)', veuf: 'Veuf / veuve' };
export const LEAVES: Record<string, string> = {
  conge_paye: 'Congé payé', maladie: 'Maladie', sans_solde: 'Sans solde', exceptionnel: 'Exceptionnel',
};
export const LEAVE_STATUSES: Record<string, string> = { en_attente: 'En attente', approuve: 'Approuvé', refuse: 'Refusé', annule: 'Annulé' };
export const ATTENDANCE: Record<string, string> = { present: 'Présent', retard: 'Retard', teletravail: 'Télétravail', absent: 'Absent' };
