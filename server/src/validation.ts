import { z } from 'zod';

export const email = z.email('Adresse e-mail invalide.').max(200);
export const newPassword = z.string()
  .min(10, 'Le mot de passe doit contenir au moins 10 caractères.')
  .refine((v) => Buffer.byteLength(v) <= 72, 'Mot de passe trop long.');
export const personName = z.string().trim().min(2, 'Nom trop court.').max(60);
/** Champ facultatif : une chaîne vide efface la valeur. */
export const optionalText = z.string().trim().max(300).nullish().transform((v) => v || null);
export const isoDate = z.iso.date('Date invalide.');
export const optionalDate = z.union([isoDate, z.literal('')]).nullish().transform((v) => v || null);
export const contractType = z.enum(['cdi', 'cdd', 'stage', 'freelance'], 'Contrat invalide.');
export const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Mois invalide.');
export const uuid = z.uuid('Identifiant invalide.');
export const optionalId = z.union([uuid, z.literal('')]).nullish().transform((v) => v || null);
