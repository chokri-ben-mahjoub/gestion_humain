import { useInfiniteQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type HistoryItem, type Page, type Role } from '../api';
import { fullDate, pageNames, roles } from '../format';
import { t } from '../i18n';
import Icon, { type IconName } from './Icon';
import { Alert, Empty, Loaded } from './ui';

const icons: Record<HistoryItem['action'], IconName> = { creation: 'plus', modification: 'edit', mot_de_passe: 'lock', acces: 'users' };

const fields: Record<string, string> = {
  firstName: t('Prénom'), lastName: t('Nom'), email: t('E-mail'), role: t('Rôle'), isActive: t('Compte'), phone: t('Téléphone'),
  jobTitle: t('Poste'), department: t('Service'), manager: t('Responsable'), hireDate: t('Date d’embauche'),
  annualLeaveDays: t('Jours de congé par an'), salary: t('Salaire'), personal: t('Informations personnelles'),
  clockId: t('Numéro dans la pointeuse'),
};

function shown(field: string, value: string | boolean): string {
  if (typeof value === 'boolean') return value ? t('Actif') : t('Désactivé');
  // Isolé du texte voisin : en arabe, la flèche entre deux e-mails garde ainsi le bon sens.
  return field === 'role' ? roles[value as Role] : `\u2068${value}\u2069`;
}

/** Titre de l'action et détail ligne par ligne. */
function describe(h: HistoryItem): { title: string; lines: string[] } {
  const name = h.target ?? t('Employé supprimé');
  if (h.action === 'creation') return { title: t('Compte de {name} créé', { name }), lines: [`${t('Rôle')} : ${roles[h.data.role]}`] };
  if (h.action === 'mot_de_passe') {
    const self = h.actorId !== null && h.actorId === h.targetId;
    return { title: self ? t('{name} a changé son mot de passe', { name }) : t('Mot de passe de {name} remplacé', { name }), lines: [] };
  }
  if (h.action === 'acces') {
    const split = (key: string) => {
      const [role, page] = key.split(':') as [Role, Page];
      return { role: roles[role], page: pageNames[page] };
    };
    return {
      title: t('Accès par rôle modifiés'),
      lines: [...h.data.closed.map((k) => t('Fermé : {page} ({role})', split(k))), ...h.data.opened.map((k) => t('Ouvert : {page} ({role})', split(k)))],
    };
  }
  const changes = Object.entries(h.data.changes);
  const unnamed = changes.filter(([, v]) => !v).map(([key]) => fields[key] ?? key);
  return {
    title: t('Compte de {name} modifié', { name }),
    lines: [
      ...changes.flatMap(([key, v]) => (v ? [`${fields[key] ?? key} : ${shown(key, v[0])} ${t('→')} ${shown(key, v[1])}`] : [])),
      ...(unnamed.length ? [t('Modifié : {fields}', { fields: unnamed.join(', ') })] : []),
    ],
  };
}

export default function History() {
  const [action, setAction] = useState<HistoryItem['action'] | ''>('');
  const query = useInfiniteQuery({
    queryKey: ['history', action],
    queryFn: ({ pageParam }) => api<{ items: HistoryItem[]; more: boolean }>(`/users/history?action=${action}${pageParam ? `&before=${pageParam}` : ''}`),
    initialPageParam: 0,
    getNextPageParam: (last) => (last.more ? last.items.at(-1)!.id : undefined),
  });
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted">{t('Les actions sont enregistrées à partir de la mise en place de l’historique.')}</p>
        <select className="input sm:!w-60" aria-label={t('Type d’action')} value={action} onChange={(e) => setAction(e.target.value as typeof action)}>
          <option value="">{t('Toutes les actions')}</option>
          <option value="creation">{t('Créations de compte')}</option>
          <option value="modification">{t('Modifications')}</option>
          <option value="mot_de_passe">{t('Mots de passe')}</option>
          <option value="acces">{t('Accès par rôle')}</option>
        </select>
      </div>
      <Loaded query={query}>{({ pages }) => {
        const items = pages.flatMap((p) => p.items);
        return items.length === 0 ? <Empty>{t('Aucune action enregistrée.')}</Empty> : (
          <ul className="space-y-2">
            {items.map((h) => {
              const { title, lines } = describe(h);
              return (
                <li key={h.id} className="card flex items-start gap-3 !p-3 sm:!p-4">
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand/15 text-brand-strong"><Icon name={icons[h.action]} /></span>
                  <div className="min-w-0 flex-1 text-sm">
                    <p className="font-extrabold">{title}</p>
                    {lines.map((line) => <p key={line} className="break-words">{line}</p>)}
                    <p className="mt-0.5 text-muted">{t('Par {name}', { name: h.actor ?? t('Auteur inconnu') })} · {fullDate(h.day)} · <bdi>{h.time}</bdi></p>
                  </div>
                </li>
              );
            })}
          </ul>
        );
      }}</Loaded>
      {query.data && <div className="mt-3"><Alert>{query.error?.message}</Alert></div>}
      {query.hasNextPage && (
        <button type="button" className="btn-ghost mt-3 w-full" disabled={query.isFetchingNextPage} onClick={() => query.fetchNextPage()}>{t('Voir plus')}</button>
      )}
    </>
  );
}
