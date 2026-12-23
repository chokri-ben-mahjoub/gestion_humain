import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { api, type Dashboard, type Deadline } from '../api';
import { useAuth, useOpenPage } from '../auth';
import Icon, { type IconName } from '../components/Icon';
import { Avatar, Badge, Empty, Loaded, PageTitle } from '../components/ui';
import PointageCard from '../components/PointageCard';
import { deadlineKinds, fullDate, leaveTypes, period, shortDate, weekDate } from '../format';
import { t } from '../i18n';

function Figure({ label, value, detail, icon, to, accent }: {
  label: string; value: number; detail: string; icon: IconName; to: string; accent?: boolean;
}) {
  return (
    <Link to={to} className={`card block transition hover:-translate-y-0.5 ${accent ? '!border-transparent !bg-forest text-white' : ''}`}>
      <span className="flex items-start justify-between gap-2">
        <span className={`text-sm font-bold ${accent ? 'text-white/75' : 'text-muted'}`}>{label}</span>
        <span className={`grid size-9 place-items-center rounded-xl ${accent ? 'bg-lime text-forest' : 'bg-soft text-brand-strong'}`}><Icon name={icon} /></span>
      </span>
      <span className="mt-2 block font-display text-4xl font-extrabold">{value}</span>
      <span className={`mt-1 block text-sm ${accent ? 'text-white/75' : 'text-muted'}`}>{detail}</span>
    </Link>
  );
}

function Trend({ data }: { data: Dashboard['trend'] }) {
  const [active, setActive] = useState<number | null>(null);
  const max = Math.max(1, ...data.map((d) => d.present + d.absent));
  const shown = data[active ?? data.length - 1]!;
  return (
    <section className="card lg:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-extrabold">{t('Présences sur 10 jours ouvrés')}</h2>
        <div className="flex gap-4 text-sm font-semibold text-muted">
          <span className="flex items-center gap-1.5"><i className="size-3 rounded bg-present" />{t('Présents')}</span>
          <span className="flex items-center gap-1.5"><i className="size-3 rounded bg-absent" />{t('Absents')}</span>
        </div>
      </div>
      <p className="mt-1 text-sm text-muted" aria-live="polite">
        {shortDate(shown.day)} : <b className="text-ink">{t('{p} présent(s), {a} absent(s)', { p: shown.present, a: shown.absent })}</b>
      </p>
      <div className="mt-4 flex h-48 items-stretch gap-1 sm:gap-3" onMouseLeave={() => setActive(null)}>
        {data.map((d, i) => (
          <button key={d.day} type="button" onMouseEnter={() => setActive(i)} onFocus={() => setActive(i)} onClick={() => setActive(i)}
            aria-label={`${shortDate(d.day)} : ${t('{p} présent(s), {a} absent(s)', { p: d.present, a: d.absent })}`}
            className={`flex min-w-0 flex-1 flex-col items-center justify-end gap-2 rounded-xl ${active === i ? 'bg-soft' : ''}`}>
            <span className="flex w-full max-w-7 flex-1 flex-col justify-end gap-0.5 border-b border-line">
              {d.absent > 0 && <span className="rounded-t bg-absent" style={{ height: `${(d.absent / max) * 100}%` }} />}
              {d.present > 0 && <span className={`bg-present ${d.absent ? '' : 'rounded-t'}`} style={{ height: `${(d.present / max) * 100}%` }} />}
            </span>
            <span className="text-[10px] font-semibold text-muted sm:text-xs">{d.day.slice(8)}/{d.day.slice(5, 7)}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

function Deadlines({ list, today }: { list: Deadline[]; today: string }) {
  return (
    <section className="card lg:col-span-3">
      <h2 className="text-lg font-extrabold">{t('Échéances à suivre')}</h2>
      <p className="mb-4 text-sm text-muted">{t('Contrats, essais et départs des 30 prochains jours ou dépassés')}</p>
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {list.map((d) => {
          const late = d.day !== null && d.day < today;
          return (
            <li key={`${d.employeeId}${d.kind}`} className="flex items-center gap-3 rounded-2xl bg-soft p-3">
              <Avatar name={d.employee} id={d.employeeId} />
              <span className="min-w-0 flex-1 text-sm">
                <span className="block truncate font-bold">{d.employee}</span>
                <span className="block text-muted">{deadlineKinds[d.kind]}{d.day && ` · ${fullDate(d.day)}`}</span>
              </span>
              {late && <Badge tone="bad">{d.kind === 'depart' ? t('Compte à désactiver') : t('Dépassé')}</Badge>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export default function TableauDeBord() {
  const { user } = useAuth();
  const open = useOpenPage();
  const query = useQuery({ queryKey: ['dashboard'], queryFn: () => api<Dashboard>('/dashboard') });
  return (
    <>
      <PageTitle title={t('Bonjour, {name}', { name: user!.firstName })} subtitle={query.data && weekDate(query.data.today)} />
      <Loaded query={query}>{(d) => {
        const biggest = Math.max(1, ...d.departments.map((x) => x.count));
        return (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
              <Figure accent label={t('Effectif')} value={d.headcount} detail={user!.role === 'manager' ? t('dans mon équipe') : t('personnes actives')} icon="users" to={open('employes') ? '/employes' : '/'} />
              {open('presences') && <Figure label={t('Présents')} value={d.present} detail={t('dont {n} en retard', { n: d.late })} icon="check" to="/presences" />}
              {open('presences') && <Figure label={t('Absents')} value={d.absent + d.onLeave} detail={t('dont {n} en congé', { n: d.onLeave })} icon="alert" to="/presences" />}
              {open('conges') && <Figure label={t('Congés en attente')} value={d.pendingLeaves} detail={t('à valider')} icon="leave" to="/conges" />}
            </div>
            <div className="grid gap-4 lg:grid-cols-3">
              {!!d.deadlines?.length && <Deadlines list={d.deadlines} today={d.today} />}
              {open('presences') && <Trend data={d.trend} />}
              {open('presences') && <PointageCard />}
              <section className="card">
                <h2 className="mb-4 text-lg font-extrabold">{t('Effectif par service')}</h2>
                <ul className="space-y-3">
                  {d.departments.map((s) => (
                    <li key={s.name}>
                      <div className="flex justify-between text-sm"><span className="font-semibold">{t(s.name)}</span><span className="text-muted">{s.count}</span></div>
                      <div className="mt-1 h-2 rounded-full bg-soft"><div className="h-2 rounded-full bg-brand" style={{ width: `${(s.count / biggest) * 100}%` }} /></div>
                    </li>
                  ))}
                </ul>
              </section>
              {(open('conges') || open('planning')) && <section className="card lg:col-span-2">
                <h2 className="mb-4 text-lg font-extrabold">{t('Congés des 14 prochains jours')}</h2>
                {d.upcoming.length === 0 ? <Empty>{t('Personne en congé sur cette période.')}</Empty> : (
                  <ul className="grid gap-3 sm:grid-cols-2">
                    {d.upcoming.map((l) => (
                      <li key={`${l.employee}${l.startDate}`} className="flex items-center gap-3 rounded-2xl bg-soft p-3">
                        <Avatar name={l.employee} id={l.employeeId} />
                        <span className="min-w-0 text-sm">
                          <span className="block truncate font-bold">{l.employee}</span>
                          <span className="block text-muted">{leaveTypes[l.type]} · {period(l.startDate, l.endDate)}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>}
            </div>
          </div>
        );
      }}</Loaded>
    </>
  );
}
