import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { api, type ContractSettings, type ContractTemplate, type ContractType } from '../api';
import { contracts as types } from '../format';
import { t } from '../i18n';
import { ask } from './Confirmation';
import ExportButton from './ExportButton';
import Icon from './Icon';
import { Alert, Badge, Loaded, Panel } from './ui';

interface Data { settings: ContractSettings; defaults: Record<ContractType, ContractTemplate>; variables: string[] }

/** Ce que chaque mot entre accolades devient dans le contrat. */
const meanings: Record<string, string> = {
  nom: t('Nom de la personne'), entreprise: t('Nom de l’entreprise'), poste: t('Poste'), periode: t('Dates du contrat'),
  debut: t('Date de début'), fin: t('Date de fin'), fin_essai: t('Fin de l’essai'), motif: t('Motif du CDD'),
  precisions: t('Précisions sur le motif'), lieu: t('Lieu de travail'), heures: t('Heures par semaine'),
  salaire: t('Salaire et devise'), conges: t('Jours de congé par an'), clauses: t('Clauses particulières'),
};

/** Articles d'un modèle : la liste et l'article choisi côte à côte ; sur téléphone, l'un ou l'autre. */
function Articles({ template, variables, onChange }: { template: ContractTemplate; variables: string[]; onChange: (value: ContractTemplate) => void }) {
  const [open, choose] = useState<number | null>(null);
  const setOpen = (n: number | null) => { cursor.current = null; choose(n); };
  const area = useRef<HTMLTextAreaElement>(null);
  /** Dernière sélection dans le texte ; vide, un mot s'ajoute à la fin. */
  const cursor = useRef<[number, number] | null>(null);
  const { articles } = template;
  const set = (list: ContractTemplate['articles']) => onChange({ ...template, articles: list });
  const patch = (i: number, value: Partial<ContractTemplate['articles'][number]>) => set(articles.map((a, j) => (j === i ? { ...a, ...value } : a)));
  const move = (i: number, to: number) => {
    const list = [...articles];
    list.splice(to, 0, ...list.splice(i, 1));
    set(list);
    setOpen(to);
  };
  const insert = (i: number, word: string) => {
    const text = articles[i]!.text;
    const [start, end] = cursor.current ?? [text.length, text.length];
    patch(i, { text: `${text.slice(0, start)}{${word}}${text.slice(end)}` });
    // Après l'affichage du nouveau texte, le curseur suit le mot ajouté.
    requestAnimationFrame(() => { area.current?.focus(); area.current?.setSelectionRange(start + word.length + 2, start + word.length + 2); });
  };
  const small = 'btn-ghost !min-h-9 !px-2';
  // Au départ, un grand écran montre le premier article et un téléphone la liste.
  const i = open ?? 0;
  const a = articles[i]!;
  return (
    <div className="grid gap-4 sm:grid-cols-[15rem_1fr]">
      <div className={open === null ? '' : 'max-sm:hidden'}>
        <ol className="space-y-0.5">
          {articles.map((x, n) => (
            <li key={n}>
              <button type="button" aria-current={n === i} onClick={() => setOpen(n)}
                className={`block w-full cursor-pointer truncate rounded-xl px-3 py-1.5 text-start text-sm font-semibold ${n === i ? 'sm:bg-soft' : 'text-muted hover:text-ink'}`}>
                {n + 1}. {x.title || t('Titre de l’article')}
              </button>
            </li>
          ))}
        </ol>
        <button type="button" className="btn-ghost mt-2 !min-h-9 w-full" disabled={articles.length >= 40} onClick={() => { set([...articles, { title: '', text: '' }]); setOpen(articles.length); }}>
          <Icon name="plus" className="size-4" />{t('Ajouter un article')}
        </button>
      </div>
      <div className={`space-y-2 ${open === null ? 'max-sm:hidden' : ''}`}>
        <div className="flex items-center gap-1.5">
          <button type="button" className={`${small} sm:hidden`} onClick={() => setOpen(null)}><Icon name="left" className="size-4 rtl:rotate-180" />{t('Liste')}</button>
          <p className="flex-1 font-extrabold">{t('Article {n}', { n: i + 1 })}</p>
          <button type="button" className={small} disabled={i === 0} aria-label={t('Monter l’article {n}', { n: i + 1 })} onClick={() => move(i, i - 1)}><Icon name="left" className="size-4 rotate-90" /></button>
          <button type="button" className={small} disabled={i === articles.length - 1} aria-label={t('Descendre l’article {n}', { n: i + 1 })} onClick={() => move(i, i + 1)}><Icon name="left" className="size-4 -rotate-90" /></button>
          <button type="button" className={small} disabled={articles.length === 1} aria-label={t('Retirer l’article {n}', { n: i + 1 })} onClick={() => { set(articles.filter((_, j) => j !== i)); setOpen(null); }}><Icon name="close" className="size-4" /></button>
        </div>
        <input className="input" aria-label={t('Titre de l’article')} placeholder={t('Titre de l’article')} maxLength={120} value={a.title} onChange={(e) => patch(i, { title: e.target.value })} />
        <textarea key={i} ref={area} onSelect={(e) => { cursor.current = [e.currentTarget.selectionStart, e.currentTarget.selectionEnd]; }} className="input py-2.5" aria-label={t('Texte de l’article')} rows={7} maxLength={3000} value={a.text} onChange={(e) => patch(i, { text: e.target.value })} />
        <p className="text-sm text-muted">{t('Mots remplacés automatiquement')}</p>
        <div className="flex flex-wrap gap-1.5">
          {variables.map((word) => (
            <button key={word} type="button" title={`{${word}}`} className="cursor-pointer rounded-xl bg-soft px-2.5 py-1 text-xs font-semibold hover:text-brand-strong" onClick={() => insert(i, word)}>{meanings[word] ?? word}</button>
          ))}
        </div>
        <p className="text-sm text-muted">{t('Un article avec {fin_essai} ou {clauses} disparaît si le contrat n’en a pas.')}</p>
      </div>
    </div>
  );
}

function Editor({ data, onClose }: { data: Data; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<ContractType | 'entreprise'>('cdi');
  const [draft, setDraft] = useState(data.settings);
  const [dirty, setDirty] = useState(false);
  const save = useMutation({
    mutationFn: () => api('/contracts/settings', draft, 'PUT'),
    onSuccess: () => { setDirty(false); void queryClient.invalidateQueries({ queryKey: ['contract-settings'] }); },
  });
  const change = (value: Partial<ContractSettings>) => { save.reset(); setDirty(true); setDraft({ ...draft, ...value }); };
  const setTemplate = (type: ContractType, value: ContractTemplate | null) => change({ templates: { ...draft.templates, [type]: value } });
  const field = (name: 'signatory' | 'signatoryRole' | 'city', label: string) => (
    <label className="block"><span className="label">{label}</span>
      <input className="input" maxLength={120} value={draft[name]} onChange={(e) => change({ [name]: e.target.value })} />
    </label>
  );
  return (
    <Panel size="large" title={t('Modèles de contrat')} onClose={onClose}
      unsaved={dirty && t('Vos changements sur les modèles seront perdus.')}
      tabs={{ value: tab, onChange: (v) => setTab(v as typeof tab), options: [...Object.entries(types), ['entreprise', t('Signature')]] as [string, string][] }}
      footer={(
        <>
          <div className="w-full empty:hidden"><Alert>{save.error?.message}</Alert><Alert tone="good">{save.isSuccess && t('Modèles enregistrés.')}</Alert></div>
          {tab !== 'entreprise' && !dirty && <ExportButton key={tab} path={`/contracts/settings/${tab}/pdf`} filename={`modele-${tab}.pdf`} label={t('Aperçu PDF')} />}
          {tab !== 'entreprise' && dirty && <p className="flex-1 basis-40 text-sm text-muted">{t('Enregistrez pour voir l’aperçu à jour.')}</p>}
          <button type="button" className="btn-primary flex-1" disabled={!dirty || save.isPending} onClick={() => save.mutate()}>{t('Enregistrer les modèles')}</button>
        </>
      )}>
      <div className="space-y-4">
        {tab === 'entreprise' ? (
          <>
            <p className="text-sm text-muted">{t('Ces informations apparaissent sur tous les contrats.')}</p>
            <div className="grid gap-3 sm:grid-cols-2">
              {field('signatory', t('Représentant de l’entreprise'))}
              {field('signatoryRole', t('Sa fonction'))}
              {field('city', t('Ville de signature'))}
            </div>
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="flex-1 basis-60 text-sm text-muted">{t('Faites relire vos modèles par un juriste. Les contrats sont en français.')}</p>
              {draft.templates[tab] && (
                <>
                  <Badge tone="info">{t('Modifié')}</Badge>
                  <button type="button" className="btn-ghost !min-h-9" onClick={() => ask({
                    title: t('Remettre le modèle d’origine ?'), detail: t('Vos changements sur ce modèle seront remplacés à l’enregistrement.'),
                    action: t('Remettre'), run: () => setTemplate(tab, null),
                  })}>{t('Remettre le modèle d’origine')}</button>
                </>
              )}
            </div>
            <label className="block"><span className="label">{t('Titre du contrat')}</span>
              <input className="input" maxLength={120} value={(draft.templates[tab] ?? data.defaults[tab]).title}
                onChange={(e) => setTemplate(tab, { ...(draft.templates[tab] ?? data.defaults[tab]), title: e.target.value })} />
            </label>
            <Articles key={tab} template={draft.templates[tab] ?? data.defaults[tab]} variables={data.variables} onChange={(value) => setTemplate(tab, value)} />
          </>
        )}
      </div>
    </Panel>
  );
}

/** Modèles et signataire des contrats à signer, pour les RH. */
export default function ContractTemplates({ onClose }: { onClose: () => void }) {
  // Toujours relus à l'ouverture : une copie ancienne effacerait les changements d'un collègue.
  const query = useQuery({ queryKey: ['contract-settings'], queryFn: () => api<Data>('/contracts/settings'), gcTime: 0 });
  if (query.data) return <Editor data={query.data} onClose={onClose} />;
  return <Panel size="large" title={t('Modèles de contrat')} onClose={onClose}><Loaded query={query}>{() => null}</Loaded></Panel>;
}
