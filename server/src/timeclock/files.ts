import { readSheet } from 'read-excel-file/node';
import { HttpError } from '../errors.js';
import { addDays } from './compute.js';
import { normalizePin, punchTime, type Punch } from './service.js';

type Cell = string | number | boolean | Date | null;
export type DateOrder = 'auto' | 'jma' | 'mja';
export interface Mapping { pin: number; date: number; /** Vide : la colonne de date contient aussi l'heure. */ times: number[]; order: DateOrder }
export interface Table { headers: string[]; rows: Cell[][]; /** Rang de la première ligne de données dans le fichier. */ firstRow: number }

const pad = (n: number) => String(n).padStart(2, '0');

/** Découpe un texte CSV, guillemets compris. */
function parseCsv(text: string): string[][] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 30);
  const count = (separator: string) => lines.reduce((n, l) => n + l.split(separator).length - 1, 0);
  const separator = ['\t', ';', ','].reduce((best, s) => (count(s) > count(best) ? s : best));
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const endCell = () => { row.push(cell.trim()); cell = ''; };
  const endRow = () => { endCell(); if (row.some(Boolean)) rows.push(row); row = []; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"' && !cell.trim()) quoted = true;
    else if (c === separator) endCell();
    else if (c === '\n') endRow();
    else if (c !== '\r') cell += c;
  }
  endRow();
  return rows;
}

function decode(content: Buffer): string {
  if (content[0] === 0xff && content[1] === 0xfe) return new TextDecoder('utf-16le').decode(content);
  if (content[0] === 0xfe && content[1] === 0xff) return new TextDecoder('utf-16be').decode(content);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(content); } catch { return new TextDecoder('windows-1252').decode(content); }
}

/** Partie date et partie heure d'une cellule. */
function dateParts(cell: Cell | undefined): { a: number; b: number; c: number; iso: boolean } | null {
  if (cell instanceof Date) return { a: cell.getUTCFullYear(), b: cell.getUTCMonth() + 1, c: cell.getUTCDate(), iso: true };
  const text = String(cell ?? '');
  const iso = /(?:^|\D)(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(text);
  if (iso) return { a: Number(iso[1]), b: Number(iso[2]), c: Number(iso[3]), iso: true };
  const local = /(?:^|\D)(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?!\d)/.exec(text);
  if (local) return { a: Number(local[1]), b: Number(local[2]), c: Number(local[3]!.length === 2 ? `20${local[3]}` : local[3]), iso: false };
  return null;
}

/** Toutes les heures d'une cellule : « 08:01 12:03 13:00 17:30 » en contient quatre. */
function timesOf(cell: Cell | undefined): string[] {
  if (cell instanceof Date || typeof cell === 'number') {
    // Une heure Excel est une fraction de jour ; l'arrondi à la seconde corrige sa précision.
    if (typeof cell === 'number' && (cell < 0 || cell >= 1)) return [];
    const seconds = Math.round((typeof cell === 'number' ? cell * 86_400_000 : cell.getTime()) / 1000);
    const t = ((seconds % 86_400) + 86_400) % 86_400;
    return [`${pad(Math.floor(t / 3600))}:${pad(Math.floor(t / 60) % 60)}:${pad(t % 60)}`];
  }
  const found: string[] = [];
  for (const m of String(cell ?? '').matchAll(/(?<![\d:])(\d{1,2})[:hH](\d{2})(?::(\d{2}))?(?:\.\d+)?\s*([AaPp])?/g)) {
    let hour = Number(m[1]);
    if (m[4]) hour = (hour % 12) + (/p/i.test(m[4]) ? 12 : 0);
    if (hour < 24 && Number(m[2]) < 60 && Number(m[3] ?? 0) < 60) found.push(`${pad(hour)}:${m[2]}:${m[3] ?? '00'}`);
  }
  return found;
}

const plain = (cell: Cell) => String(cell ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9؀-ۿ]+/g, ' ').trim();
const PIN = /^(ac no|no|n|numero.*|id|user id|userid|enno|en no|pin|badge|matricule|code.*|personnel id|person id|employee id|emp code|emp id|id utilisateur|identifiant.*|رقم.*|المعرف)$/;
const DATE_TIME = /^(date ?time|date et heure|date heure|horodatage|punch time|punch.*|time|temps|pointage|check time|التاريخ والوقت)$/;
const DATE = /^(date.*|jour|day|التاريخ|اليوم)$/;
const TIMES = /^(arrivee.*|entree.*|debut.*|sortie.*|depart|depart \d|heure|heure (d |de )?(arrivee|depart|entree|sortie|debut|fin).*|clock in.*|clock out.*|check ?in.*|check ?out.*|in|out|time|time in|time out|pointages?.*|fin|الدخول|الخروج|الوقت|الساعة)$/;

const isData = (row: Cell[]) => row.some((c) => dateParts(c));

/** Lit un fichier Excel, CSV ou texte (attlog.dat) et repère sa ligne de titres. */
export async function readTable(content: Buffer): Promise<Table> {
  let all: Cell[][];
  if (content.subarray(0, 2).toString('latin1') === 'PK') {
    try { all = await readSheet(content) as Cell[][]; } catch { throw new HttpError(400, 'Fichier Excel illisible.'); }
  } else if (content.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))) {
    throw new HttpError(400, 'Ancien format Excel (.xls) : ouvrez le fichier et enregistrez-le en .xlsx ou en CSV.');
  } else {
    const text = decode(content);
    if (text.includes('\0')) throw new HttpError(400, 'Format non reconnu : utilisez un fichier .xlsx, .csv, .txt ou .dat.');
    all = parseCsv(text.replace(/^\ufeff/, ''));
  }
  const first = all.findIndex(isData);
  if (first < 0) throw new HttpError(400, 'Aucune date trouvée dans ce fichier.');
  // La ligne de titres est la dernière ligne remplie avant les données.
  let title = first - 1;
  while (title >= 0 && all[title]!.filter((c) => c !== null && c !== '').length < 2) title--;
  const width = all.slice(first, first + 200).reduce((n, r) => Math.max(n, r.length), 0);
  return {
    headers: Array.from({ length: width }, (_, i) => (title >= 0 ? String(all[title]![i] ?? '').trim() : '')),
    rows: all.slice(first), firstRow: first + 1,
  };
}

/** Propose les colonnes d'après leurs titres, sinon d'après leur contenu. */
export function guessMapping({ headers, rows }: Table): Mapping {
  const titles = headers.map(plain);
  const sample = rows.slice(0, 50);
  const has = (i: number, test: (cell: Cell | undefined) => boolean) => sample.some((r) => test(r[i]));
  const find = (test: (title: string, i: number) => boolean) => titles.findIndex(test);
  const both = (cell: Cell | undefined) => !!dateParts(cell) && timesOf(cell).some((x) => x !== '00:00:00');

  let date = find((title, i) => DATE_TIME.test(title) && has(i, both));
  if (date < 0) date = find((title, i) => DATE.test(title) && has(i, (c) => !!dateParts(c)));
  if (date < 0) date = find((_, i) => has(i, both));
  if (date < 0) date = Math.max(0, find((_, i) => has(i, (c) => !!dateParts(c))));
  const withTime = has(date, both);
  let pin = -1;
  // « AC-No. » et « Matricule » avant un simple « No. », souvent un numéro de ligne.
  for (const pattern of [/^(ac no|enno|en no|user ?id|personnel id|person id|employee id|emp code|emp id|matricule|badge|pin|identifiant.*|id utilisateur|id)$/, PIN]) {
    if (pin < 0) pin = find((title, i) => i !== date && pattern.test(title));
  }
  if (pin < 0) pin = find((_, i) => i !== date && has(i, (c) => /^\s*'?\d+\s*$/.test(String(c ?? ''))));
  if (pin < 0) pin = date === 0 ? 1 : 0;
  const times = withTime ? [] : titles.map((_, i) => i).filter((i) => i !== date && i !== pin && has(i, (c) => timesOf(c).length > 0)
    && (!titles.some(Boolean) || TIMES.test(titles[i]!)));
  return { pin, date, times, order: 'auto' };
}

/** Transforme les lignes en pointages. Une heure plus petite que la précédente sur la même ligne est le lendemain. */
export function toPunches({ rows, firstRow }: Table, mapping: Mapping): { punches: Punch[]; invalid: number; invalidRows: number[]; order: 'jma' | 'mja' } {
  let order: 'jma' | 'mja' = mapping.order === 'mja' ? 'mja' : 'jma';
  if (mapping.order === 'auto') {
    // 25/12 est sûrement jour/mois, 12/25 sûrement mois/jour ; dans le doute, l'usage local.
    const local = rows.map((r) => dateParts(r[mapping.date])).filter((d) => d && !d.iso);
    if (local.some((d) => d!.b > 12) && !local.some((d) => d!.a > 12)) order = 'mja';
  }
  const punches: Punch[] = [];
  const invalidRows: number[] = [];
  rows.forEach((row, i) => {
    const raw = row[mapping.pin];
    const pin = normalizePin(String(typeof raw === 'number' ? Math.trunc(raw) : raw ?? '').replace(/^'/, ''));
    const parts = dateParts(row[mapping.date]);
    const cells = mapping.times.length ? mapping.times : [mapping.date];
    const times = cells.flatMap((c) => timesOf(row[c]));
    if (parts && pin) {
      const [y, m, d] = parts.iso ? [parts.a, parts.b, parts.c] : order === 'jma' ? [parts.c, parts.b, parts.a] : [parts.c, parts.a, parts.b];
      let day = `${y}-${pad(m)}-${pad(d)}`;
      // Une journée sans heure (repos, absence) n'est pas une erreur quand les heures ont leurs colonnes.
      if (punchTime.safeParse(`${day}T00:00`).success && (times.length || mapping.times.length)) {
        times.forEach((time, k) => {
          if (k && time < times[k - 1]!) day = addDays(day, 1);
          punches.push({ pin, at: `${day}T${time}` });
        });
        return;
      }
    }
    if (row.some((c) => c !== null && c !== '')) invalidRows.push(firstRow + i);
  });
  return { punches, invalid: invalidRows.length, invalidRows: invalidRows.slice(0, 5), order };
}

export const show = (cell: Cell | undefined) => (cell instanceof Date
  ? cell.toISOString().slice(0, 19).replace('T', ' ').replace(/^(1899|1900|1904)-\d\d-\d\d /, '').replace(/ 00:00:00$/, '')
  : typeof cell === 'number' && cell > 0 && cell < 1 ? timesOf(cell)[0]! : String(cell ?? '')).slice(0, 60);
