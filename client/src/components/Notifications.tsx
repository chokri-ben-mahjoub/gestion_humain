import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { api, type Notification } from '../api';
import { deadlineKinds, duration, expenseCategories, fullDate, leaveTypes, loanKinds, money, monthName, period, requestTypes, shortDate, today } from '../format';
import { t } from '../i18n';
import Icon, { type IconName } from './Icon';
import { Alert, Empty, Loaded, Panel } from './ui';

const pages = {
  conge: { icon: 'leave', demande: '/conges?vue=equipe', decision: '/conges?vue=miennes' },
  pret: { icon: 'money', demande: '/paie?vue=avances', decision: '/paie?vue=mesAvances' },
  frais: { icon: 'money', demande: '/paie?vue=frais', decision: '/paie?vue=mesFrais' },
  administrative: { icon: 'document', demande: '/demandes?vue=toutes', decision: '/demandes?vue=miennes' },
  heures: { icon: 'clock', demande: '/presences?vue=heures', decision: '/presences?vue=heures' },
} as const;

/** Ce que la notification affiche, et la page qu'elle ouvre. */
function describe(n: Notification): { icon: IconName; title: string; detail: string; to: string } {
  if (n.kind === 'paie') {
    return { icon: 'money', title: t('Fiche de paie disponible'), detail: monthName(n.data.month), to: '/paie?vue=moi' };
  }
  if (n.kind === 'evaluation') {
    const { step, employee } = n.data;
    if (step === 'terminee') return { icon: 'star', title: t('Évaluation confirmée par {name}', { name: employee }), detail: t('Elle est maintenant définitive.'), to: '/evaluations?vue=equipe' };
    return step === 'ouverte'
      ? { icon: 'star', title: t('Votre évaluation est ouverte'), detail: t('Écrivez votre auto-évaluation.'), to: '/evaluations?vue=miennes' }
      : { icon: 'star', title: t('Votre évaluation est prête'), detail: t('Lisez-la, puis confirmez.'), to: '/evaluations?vue=miennes' };
  }
  if (n.kind === 'echeance') {
    const { kind, day, employee } = n.data;
    return { icon: 'alert', title: employee, detail: day ? `${deadlineKinds[kind]} · ${fullDate(day)}` : deadlineKinds[kind], to: '/' };
  }
  const d = n.data;
  const detail = d.about === 'conge' ? `${leaveTypes[d.type]} · ${period(d.startDate, d.endDate)}`
    : d.about === 'pret' ? loanKinds[d.type]
      : d.about === 'frais' ? `${expenseCategories[d.type]} · ${money(d.amount)}`
        : d.about === 'heures' ? `${t('Heures supplémentaires')} · ${shortDate(d.day)} · ${duration(d.minutes)}` : requestTypes[d.type];
  const { icon } = pages[d.about];
  if (n.kind === 'demande') return { icon, title: t('Demande de {name}', { name: n.data.employee }), detail, to: pages[d.about].demande };
  const titles = { approuve: t('Demande acceptée'), refuse: t('Demande refusée'), annule: t('Demande annulée par les RH') };
  return { icon, title: titles[n.data.status], detail, to: pages[d.about].decision };
}

export default function Notifications({ className }: { className: string }) {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // Contrôle chaque minute tant que l'onglet est affiché, et au retour sur l'onglet.
  const query = useQuery({
    queryKey: ['notifications'],
    queryFn: () => api<{ unread: number; items: Notification[] }>('/notifications'),
    refetchInterval: 60_000,
  });
  const read = useMutation({
    mutationFn: (id?: string) => api('/notifications/read', { id }),
  });
  const unread = query.data?.unread ?? 0;
  const show = (n: Notification, to: string) => {
    if (!n.read) read.mutate(n.id);
    setOpen(false);
    // La page visée doit montrer ce que la notification annonce, pas une copie plus ancienne.
    void queryClient.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] !== 'notifications' });
    navigate(to);
  };
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={`relative ${className}`}
        aria-label={unread ? t('Notifications ({n} à lire)', { n: unread }) : t('Notifications')}>
        <Icon name="bell" />
        {unread > 0 && (
          <span aria-hidden="true" className="absolute -end-1 -top-1 grid h-5 min-w-5 place-items-center rounded-full bg-red-600 px-1 text-[11px] font-bold text-white">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>
      {open && (
        <Panel size="moyen" title={t('Notifications')} onClose={() => setOpen(false)}>
          <Alert>{read.error?.message}</Alert>
          <Loaded query={query}>{({ items }) => items.length === 0 ? <Empty>{t('Aucune notification.')}</Empty> : (
            <>
              {unread > 0 && (
                <button type="button" className="btn-ghost mb-3" disabled={read.isPending} onClick={() => read.mutate(undefined)}>
                  <Icon name="check" className="size-4" />{t('Tout marquer comme lu')}
                </button>
              )}
              <ul className="space-y-2">
                {items.map((n) => {
                  const { icon, title, detail, to } = describe(n);
                  return (
                    <li key={n.id}>
                      <button type="button" onClick={() => show(n, to)}
                        className={`flex w-full cursor-pointer items-center gap-3 rounded-2xl p-3 text-start text-sm transition hover:bg-soft ${n.read ? '' : 'bg-soft'}`}>
                        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand/15 text-brand-strong"><Icon name={icon} /></span>
                        <span className="min-w-0 flex-1">
                          <span className={`block ${n.read ? 'font-semibold' : 'font-extrabold'}`}>{title}</span>
                          <span className="block text-muted">{detail}</span>
                          <span className="mt-0.5 block text-xs text-muted">{n.day === today() ? t('Aujourd’hui') : shortDate(n.day)}</span>
                        </span>
                        {!n.read && <span role="img" aria-label={t('Non lue')} className="size-2.5 shrink-0 rounded-full bg-red-600" />}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}</Loaded>
        </Panel>
      )}
    </>
  );
}
