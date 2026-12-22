// Traduction : le texte français sert de clé. Pour ajouter une langue, ajouter un dictionnaire ici.
import { ar } from './ar';

export type Lang = 'fr' | 'ar';

const saved = localStorage.getItem('langue');
export const lang: Lang = saved === 'fr' || saved === 'ar' ? saved : navigator.language.startsWith('ar') ? 'ar' : 'fr';
/** Format des dates et des montants. */
export const locale = lang === 'ar' ? 'ar-TN' : 'fr-FR';

document.documentElement.lang = lang;
document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';

/** La page est rechargée : les textes définis au chargement des modules changent aussi. */
export function setLang(value: Lang): void {
  localStorage.setItem('langue', value);
  location.reload();
}

export function t(french: string, values?: Record<string, string | number>): string {
  const text = lang === 'ar' ? ar[french] ?? french : french;
  return values ? text.replace(/\{(\w+)\}/g, (all, name) => String(values[name] ?? all)) : text;
}

/** Messages du serveur, dont ceux qui contiennent un nombre. */
export function translateError(message: string): string {
  const balance = /^Solde insuffisant : il vous reste (-?\d+) jour\(s\)\.$/.exec(message);
  if (balance) return t('Solde insuffisant : il vous reste {n} jour(s).', { n: balance[1]! });
  const files = /^(\d+) documents au maximum par personne\.$/.exec(message);
  if (files) return t('{n} documents au maximum par personne.', { n: files[1]! });
  return t(message);
}
