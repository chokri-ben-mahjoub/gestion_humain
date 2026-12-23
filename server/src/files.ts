import express, { type Request } from 'express';
import { HttpError } from './errors.js';

/** Types acceptés, reconnus aux premiers octets du fichier et non au type annoncé. */
const TYPES: { extensions: string[]; mime: string; magic: number[] }[] = [
  { extensions: ['pdf'], mime: 'application/pdf', magic: [0x25, 0x50, 0x44, 0x46] },
  { extensions: ['jpg', 'jpeg'], mime: 'image/jpeg', magic: [0xff, 0xd8, 0xff] },
  { extensions: ['png'], mime: 'image/png', magic: [0x89, 0x50, 0x4e, 0x47] },
  { extensions: ['docx'], mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', magic: [0x50, 0x4b, 0x03, 0x04] },
];

/** Lit le fichier envoyé tel quel dans le corps de la requête. */
export const fileBody = express.raw({ type: () => true, limit: 2 * 1024 * 1024 });

/** Valeur d'un en-tête encodé pour l'adresse ; vide si elle est absente ou mal formée. */
export function decodeHeader(header: string | undefined): string {
  try { return decodeURIComponent(header ?? ''); } catch { return ''; }
}

/** Fichier reçu par `fileBody`, nommé par l'en-tête X-Nom-Fichier. Rien si son format n'est pas reconnu. */
export function receivedFile(req: Request): { name: string; mime: string; content: Buffer } | undefined {
  const name = decodeHeader(req.get('X-Nom-Fichier')).replace(/[\p{Cc}\/\\]/gu, '').trim();
  if (!name || name.length > 150) throw new HttpError(400, 'Nom de fichier invalide.');
  const content = req.body as Buffer;
  const extension = name.split('.').pop()!.toLowerCase();
  const type = TYPES.find((t) => t.extensions.includes(extension));
  if (!type || !Buffer.isBuffer(content) || !type.magic.every((byte, i) => content[i] === byte)) return undefined;
  return { name, mime: type.mime, content };
}
