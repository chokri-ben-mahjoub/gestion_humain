import { lang, setLang } from '../i18n';

/** Propose l'autre langue, écrite dans cette langue. */
export default function Langue({ className = '' }: { className?: string }) {
  const other = lang === 'ar' ? 'fr' : 'ar';
  return (
    <button type="button" lang={other} onClick={() => setLang(other)} className={`cursor-pointer text-sm font-bold ${className}`}>
      {other === 'ar' ? 'العربية' : 'Français'}
    </button>
  );
}
