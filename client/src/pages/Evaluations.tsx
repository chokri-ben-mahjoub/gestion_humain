import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type ReviewedPerson } from '../api';
import { useAuth } from '../auth';
import Reviews, { lastReview, reviewTone } from '../components/Reviews';
import { Avatar, Badge, Empty, Loaded, Panel, PageTitle, Segmented, useStartView } from '../components/ui';
import { reviewStatuses } from '../format';
import { t } from '../i18n';

function Team() {
  const [open, setOpen] = useState<ReviewedPerson | null>(null);
  const query = useQuery({ queryKey: ['reviews', 'people'], queryFn: () => api<ReviewedPerson[]>('/reviews/people') });
  return (
    <>
      <Loaded query={query}>{(people) => people.length === 0 ? <Empty>{t('Personne à évaluer.')}</Empty> : (
        <ul className="grid gap-3 xl:grid-cols-2">
          {people.map((p) => (
            <li key={p.id}>
              <button type="button" onClick={() => setOpen(p)} className="card flex w-full cursor-pointer items-center gap-3 text-start transition hover:-translate-y-0.5">
                <Avatar name={p.name} id={p.id} />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-extrabold">{p.name}</span>
                    {p.status && <Badge tone={reviewTone[p.status]}>{reviewStatuses[p.status]}</Badge>}
                  </span>
                  <span className="block text-sm text-muted">{lastReview(p)}</span>
                  {p.objectives > 0 && <span className="block text-sm text-muted">{t('Objectifs en cours : {n}', { n: p.objectives })}</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}</Loaded>
      {open && <Panel size="large" title={open.name} onClose={() => setOpen(null)}><Reviews employeeId={open.id} /></Panel>}
    </>
  );
}

export default function Evaluations() {
  const user = useAuth().user!;
  const lead = user.role !== 'employe';
  const [view, setView] = useState<'equipe' | 'miennes'>(useStartView(lead ? ['equipe', 'miennes'] : ['miennes']));
  return (
    <>
      <PageTitle title={t('Évaluations')} subtitle={view === 'equipe' ? t('Entretiens et objectifs de chaque personne') : t('Mes entretiens et mes objectifs')}>
        {lead && <Segmented value={view} onChange={setView} options={[['equipe', t('Équipe')], ['miennes', t('Les miennes')]]} />}
      </PageTitle>
      {view === 'equipe' ? <Team /> : <div className="max-w-2xl"><Reviews employeeId={user.id} /></div>}
    </>
  );
}
