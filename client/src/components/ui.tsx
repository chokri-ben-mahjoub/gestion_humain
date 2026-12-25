import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { api } from '../api';
import { ask } from './Confirmation';
import Icon from './Icon';
import { t } from '../i18n';

const hues = ['bg-emerald-500/15 text-emerald-800 dark:text-emerald-200', 'bg-amber-500/20 text-amber-900 dark:text-amber-200',
  'bg-sky-500/15 text-sky-800 dark:text-sky-200', 'bg-rose-500/15 text-rose-800 dark:text-rose-200',
  'bg-violet-500/15 text-violet-800 dark:text-violet-200'];

/** Photos par identifiant : une seule requête partagée par tous les avatars. */
export function usePhotos() {
  return useQuery({ queryKey: ['photos'], queryFn: () => api<Record<string, string>>('/employees/photos'), staleTime: 300_000 });
}

export function Avatar({ name, id, className = 'size-10 text-sm' }: { name: string; id?: string; className?: string }) {
  const photos = usePhotos();
  const photo = id ? photos.data?.[id] : undefined;
  if (photo) return <img src={photo} alt="" className={`shrink-0 rounded-2xl object-cover ${className}`} />;
  const initials = name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  const hue = hues[[...name].reduce((sum, c) => sum + c.charCodeAt(0), 0) % hues.length];
  return <span aria-hidden="true" className={`grid shrink-0 place-items-center rounded-2xl font-bold ${hue} ${className}`}>{initials}</span>;
}

const tones = {
  good: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-200',
  warn: 'bg-amber-500/20 text-amber-900 dark:text-amber-200',
  bad: 'bg-red-500/15 text-red-800 dark:text-red-200',
  info: 'bg-sky-500/15 text-sky-800 dark:text-sky-200',
  neutral: 'bg-soft text-muted',
};
export type Tone = keyof typeof tones;

export function Badge({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-bold whitespace-nowrap ${tones[tone]}`}>{children}</span>;
}

export function PageTitle({ title, subtitle, children }: { title: string; subtitle?: string; children?: ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-extrabold sm:text-3xl">{title}</h1>
        {subtitle && <p className="mt-1 text-muted first-letter:uppercase">{subtitle}</p>}
      </div>
      <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">
        <button type="button" className="btn-ghost hidden! !px-3 lg:inline-flex! print:hidden!" title={t('Imprimer')} aria-label={t('Imprimer')} onClick={() => print()}><Icon name="print" /></button>
        {children}
      </div>
    </header>
  );
}

/** Onglet demandé par l'adresse (`?vue=`) s'il est permis, sinon le premier. */
export function useStartView<T extends string>(allowed: T[]): T {
  const asked = useSearchParams()[0].get('vue');
  return allowed.find((view) => view === asked) ?? allowed[0]!;
}

export function Segmented<T extends string>({ value, onChange, options }: {
  value: T; onChange: (value: T) => void; options: [T, ReactNode][];
}) {
  // Sur téléphone, l'onglet choisi peut se trouver hors de la partie visible.
  const active = useRef<HTMLButtonElement>(null);
  useEffect(() => { active.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [value]);
  return (
    <div className="inline-flex max-w-full gap-1 overflow-x-auto rounded-2xl bg-soft p-1" role="group">
      {options.map(([key, label]) => (
        <button key={key} ref={key === value ? active : undefined} type="button" aria-pressed={key === value} onClick={() => onChange(key)}
          className={`min-h-9 cursor-pointer rounded-xl px-3.5 text-sm font-bold whitespace-nowrap transition ${key === value ? 'bg-surface text-ink shadow-sm' : 'text-muted hover:text-ink'}`}>
          {label}
        </button>
      ))}
    </div>
  );
}

export function Alert({ children, tone = 'bad' }: { children: ReactNode; tone?: 'bad' | 'good' }) {
  if (!children) return null;
  return <p role="alert" className={`rounded-2xl px-4 py-3 text-sm font-semibold ${tones[tone]}`}>{children}</p>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-3xl border border-dashed border-line px-6 py-10 text-center text-muted">{children}</p>;
}

/** Chargement ou erreur d'une requête ; affiche `children` une fois les données là. */
export function Loaded<T>({ query, children }: {
  query: { data: T | undefined; error: Error | null }; children: (data: T) => ReactNode;
}) {
  if (query.data !== undefined) return <>{children(query.data)}</>;
  if (query.error) return <Alert>{query.error.message}</Alert>;
  return <div className="h-40 animate-pulse rounded-3xl bg-soft" aria-label={t('Chargement')} />;
}

/** Largeur du panneau selon son contenu : formulaire court, liste ou réglages, fiche complète. */
const widths = { petit: 'sm:max-w-md', moyen: 'sm:max-w-xl', large: 'sm:max-w-3xl' };

/**
 * Panneau latéral : à droite (à gauche en arabe), sur tout l'écran d'un téléphone. Titre, onglets et pied restent
 * visibles, seul le contenu défile. Au-delà d'un écran, le découper en onglets et mettre le bouton principal au pied.
 */
export function Panel({ title, onClose, size = 'petit', tabs, footer, unsaved, children }: {
  title: string; onClose: () => void; size?: keyof typeof widths; children: ReactNode;
  tabs?: { value: string; onChange: (value: string) => void; options: [string, ReactNode][] };
  footer?: ReactNode;
  /** Ce qui serait perdu : la fermeture demande alors confirmation. */
  unsaved?: string | false;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!ref.current?.open) ref.current?.showModal(); }, []);
  useEffect(() => { body.current?.scrollTo(0, 0); }, [tabs?.value]);
  const leave = () => (unsaved ? ask({ title: t('Quitter sans enregistrer ?'), detail: unsaved, action: t('Quitter'), run: onClose }) : onClose());
  return (
    <dialog ref={ref} onClose={onClose} aria-label={title}
      onCancel={(e) => { if (unsaved && e.target === e.currentTarget) { e.preventDefault(); leave(); } }}
      className={`panel m-0 ms-auto h-dvh max-h-none w-full max-w-none flex-col overflow-hidden bg-surface open:flex text-ink shadow-2xl backdrop:bg-black/50 sm:rounded-s-3xl ${widths[size]}`}>
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line px-5 py-3 sm:px-7">
        <h2 className="min-w-0 text-xl font-extrabold break-words">{title}</h2>
        <button type="button" onClick={leave} className="btn-ghost shrink-0 !min-h-10 !px-2.5" aria-label={t('Fermer')}><Icon name="close" /></button>
      </div>
      {tabs && <div className="shrink-0 border-b border-line px-5 py-2.5 sm:px-7"><Segmented {...tabs} /></div>}
      <div ref={body} className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:p-7">{children}</div>
      {footer && <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-line px-5 pt-3 pb-[max(.75rem,env(safe-area-inset-bottom))] sm:px-7">{footer}</div>}
    </dialog>
  );
}
