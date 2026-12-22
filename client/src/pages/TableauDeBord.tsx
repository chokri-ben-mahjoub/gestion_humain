import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { api, type Dashboard } from '../api';
import { useAuth } from '../auth';
import Icon, { type IconName } from '../components/Icon';
import { Avatar, Empty, Loaded, PageTitle } from '../components/ui';
import PointageCard from '../components/PointageCard';
import { leaveTypes, period, shortDate, weekDate } from '../format';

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
        <h2 className="text-lg font-extrabold">Présences sur 10 jours ouvrés</h2>
        <div className="flex gap-4 text-sm font-semibold text-muted">
          <span className="flex items-center gap-1.5"><i className="size-3 rounded bg-present" />Présents</span>
          <span className="flex items-center gap-1.5"><i className="size-3 rounded bg-absent" />Absents</span>
        </div>
      </div>
      <p className="mt-1 text-sm text-muted" aria-live="polite">
        {shortDate(shown.day)} : <b className="text-ink">{shown.present}</b> présent(s), <b className="text-ink">{shown.absent}</b> absent(s)
      </p>
      <div className="mt-4 flex h-48 items-stretch gap-1 sm:gap-3" onMouseLeave={() => setActive(null)}>
        {data.map((d, i) => (
          <button key={d.day} type="button" onMouseEnter={() => setActive(i)} onFocus={() => setActive(i)} onClick={() => setActive(i)}
            aria-label={`${shortDate(d.day)} : ${d.present} présents, ${d.absent} absents`}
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

export default function TableauDeBord() {
  const { user } = useAuth();
  const query = useQuery({ queryKey: ['dashboard'], queryFn: () => api<Dashboard>('/dashboard') });
  return (
    <>
      <PageTitle title={`Bonjour, ${user!.firstName}`} subtitle={query.data && weekDate(query.data.today)} />
      <Loaded query={query}>{(d) => {
        const biggest = Math.max(1, ...d.departments.map((x) => x.count));
        return (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
              <Figure accent label="Effectif" value={d.headcount} detail={user!.role === 'manager' ? 'dans mon équipe' : 'personnes actives'} icon="users" to="/employes" />
              <Figure label="Présents" value={d.present} detail={`dont ${d.late} en retard`} icon="check" to="/presences" />
              <Figure label="Absents" value={d.absent + d.onLeave} detail={`dont ${d.onLeave} en congé`} icon="alert" to="/presences" />
              <Figure label="Congés en attente" value={d.pendingLeaves} detail="à valider" icon="leave" to="/conges" />
            </div>
            <div className="grid gap-4 lg:grid-cols-3">
              <Trend data={d.trend} />
              <PointageCard />
              <section className="card">
                <h2 className="mb-4 text-lg font-extrabold">Effectif par service</h2>
                <ul className="space-y-3">
                  {d.departments.map((s) => (
                    <li key={s.name}>
                      <div className="flex justify-between text-sm"><span className="font-semibold">{s.name}</span><span className="text-muted">{s.count}</span></div>
                      <div className="mt-1 h-2 rounded-full bg-soft"><div className="h-2 rounded-full bg-brand" style={{ width: `${(s.count / biggest) * 100}%` }} /></div>
                    </li>
                  ))}
                </ul>
              </section>
              <section className="card lg:col-span-2">
                <h2 className="mb-4 text-lg font-extrabold">Congés des 14 prochains jours</h2>
                {d.upcoming.length === 0 ? <Empty>Personne en congé sur cette période.</Empty> : (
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
              </section>
            </div>
          </div>
        );
      }}</Loaded>
    </>
  );
}
