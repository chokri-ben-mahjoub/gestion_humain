import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api, type AttendanceStatus, type DayPerson, type Entry } from '../api';
import { useAuth } from '../auth';
import ExportButton from '../components/ExportButton';
import { ask } from '../components/Confirmation';
import Icon from '../components/Icon';
import MonthHours from '../components/MonthHours';
import Overtime from '../components/Overtime';
import PointageCard from '../components/PointageCard';
import Timeclock from '../components/Timeclock';
import { Alert, Avatar, Badge, Empty, Loaded, Modal, PageTitle, Segmented, useStartView, type Tone } from '../components/ui';
import { attendanceStatuses, duration, leaveTypes, monthName, shiftMonth, today, weekDate } from '../format';
import { t } from '../i18n';

const tone: Record<AttendanceStatus, Tone> = { present: 'good', retard: 'warn', teletravail: 'info', absent: 'bad' };

/** Heures de la journée et ce que les pointages montrent d'anormal. */
function details(e: Entry): string[] {
  return [
    e.checkIn || e.checkOut ? `${e.checkIn ?? '…'} ${t('→')} ${e.checkOut ?? '…'}` : '',
    e.worked != null ? duration(e.worked) : '',
    e.late ? t('{n} min de retard', { n: e.late }) : '',
    e.early ? t('parti {n} min plus tôt', { n: e.early }) : '',
  ].filter(Boolean);
}

function EntryForm({ person, automatic, onClose }: { person: DayPerson; automatic: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: (body: object) => api('/attendance', body, 'PUT'),
    onSuccess: () => { void queryClient.invalidateQueries(); onClose(); },
  });
  const reset = useMutation({
    mutationFn: () => api(`/attendance/${person.employeeId}/${person.day}`, undefined, 'DELETE'),
    onSuccess: () => { void queryClient.invalidateQueries(); onClose(); },
  });
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    save.mutate({ ...Object.fromEntries(new FormData(e.currentTarget)), employeeId: person.employeeId, day: person.day });
  };
  return (
    <Modal title={person.employee} onClose={onClose}>
      <form className="space-y-4" onSubmit={submit}>
        <p className="text-muted first-letter:uppercase">{weekDate(person.day)}</p>
        <Alert>{(save.error ?? reset.error)?.message}</Alert>
        <label className="block"><span className="label">{t('Statut')}</span>
          <select className="input" name="status" defaultValue={person.status ?? 'present'}>
            {Object.entries(attendanceStatuses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block"><span className="label">{t('Arrivée')}</span><input className="input" type="time" name="checkIn" defaultValue={person.checkIn ?? ''} /></label>
          <label className="block"><span className="label">{t('Départ')}</span><input className="input" type="time" name="checkOut" defaultValue={person.checkOut ?? ''} /></label>
        </div>
        <label className="block"><span className="label">{t('Note')}</span><input className="input" name="note" maxLength={300} defaultValue={person.note ?? ''} /></label>
        <button className="btn-primary w-full" disabled={save.isPending}>{t('Enregistrer')}</button>
        {automatic && person.status && (person.source === 'manuel' ? (
          <button type="button" className="btn-ghost w-full" disabled={reset.isPending} onClick={() => ask({ title: t('Revenir au calcul automatique ?'), detail: t('La saisie à la main de cette journée sera effacée.'), action: t('Effacer la saisie'), run: () => reset.mutate() })}>{t('Revenir au calcul d’après les pointages')}</button>
        ) : <p className="text-sm text-muted">{t('Une saisie à la main remplace le calcul automatique de cette journée.')}</p>)}
      </form>
    </Modal>
  );
}

function TeamSheet() {
  const [day, setDay] = useState(today);
  const [edited, setEdited] = useState<DayPerson | null>(null);
  const query = useQuery({ queryKey: ['attendance', 'day', day], queryFn: () => api<{ holiday: string | null; automatic?: boolean; people: DayPerson[] }>(`/attendance/day?day=${day}`) });
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <input className="input !w-auto" type="date" aria-label={t('Jour affiché')} value={day} max={today()} onChange={(e) => e.target.value && setDay(e.target.value)} />
        <span className="font-semibold text-muted first-letter:uppercase">{weekDate(day)}</span>
        {query.data?.holiday && <Badge tone="info">{t('Férié : {name}', { name: t(query.data.holiday) })}</Badge>}
        <span className="ms-auto"><ExportButton path={`/attendance/export?month=${day.slice(0, 7)}`} filename={`presences-${day.slice(0, 7)}.xlsx`} label={t('Excel de {month}', { month: monthName(day.slice(0, 7)) })} /></span>
      </div>
      <Loaded query={query}>{({ people, holiday }) => people.length === 0 ? <Empty>{t('Personne à afficher pour ce jour.')}</Empty> : (
        <ul className="card divide-y divide-line !py-1">
          {people.map((p) => (
            <li key={p.employeeId} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
              <Avatar name={p.employee} id={p.employeeId} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-bold">{p.employee}</p>
                <p className="truncate text-sm text-muted">{details(p).join(' · ') || p.jobTitle}{p.note && ` · ${p.note}`}</p>
              </div>
              {p.incomplete && <Badge tone="warn">{t('Pointage incomplet')}</Badge>}
              {p.status ? <Badge tone={tone[p.status]}>{attendanceStatuses[p.status]}</Badge>
                : p.leave ? <Badge tone="info">{leaveTypes[p.leave]}</Badge> : <Badge>{holiday ? t('Férié') : t('Non saisi')}</Badge>}
              {p.canEdit && (
                <button type="button" className="btn-ghost !min-h-10 !px-2.5" aria-label={t('Saisir pour {name}', { name: p.employee })} onClick={() => setEdited(p)}><Icon name="edit" className="size-4" /></button>
              )}
            </li>
          ))}
        </ul>
      )}</Loaded>
      {edited && <EntryForm person={edited} automatic={query.data?.automatic ?? false} onClose={() => setEdited(null)} />}
    </>
  );
}

function MyMonth() {
  const [month, setMonth] = useState(() => today().slice(0, 7));
  const query = useQuery({ queryKey: ['attendance', 'me', month], queryFn: () => api<{ days: Entry[] }>(`/attendance/me?month=${month}`) });
  return (
    <div className="grid items-start gap-4 lg:grid-cols-[20rem_1fr]">
      <PointageCard />
      <section className="card">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-extrabold first-letter:uppercase">{monthName(month)}</h2>
          <div className="flex gap-2">
            <button type="button" className="btn-ghost !min-h-10 !px-2.5" aria-label={t('Mois précédent')} onClick={() => setMonth(shiftMonth(month, -1))}><Icon name="left" className="size-5 rtl:rotate-180" /></button>
            <button type="button" className="btn-ghost !min-h-10 !px-2.5" aria-label={t('Mois suivant')} onClick={() => setMonth(shiftMonth(month, 1))}><Icon name="right" className="size-5 rtl:rotate-180" /></button>
          </div>
        </div>
        <Loaded query={query}>{({ days }) => days.length === 0 ? <p className="py-8 text-center text-muted">{t('Aucune saisie ce mois-ci.')}</p> : (
          <ul className="mt-2 divide-y divide-line">
            {days.map((d) => (
              <li key={d.day} className="flex items-center justify-between gap-3 py-3">
                <div>
                  <p className="font-bold first-letter:uppercase">{weekDate(d.day)}</p>
                  <p className="text-sm text-muted">{details(d).join(' · ') || '—'}{d.incomplete && ` · ${t('Pointage incomplet')}`}</p>
                </div>
                <Badge tone={tone[d.status!]}>{attendanceStatuses[d.status!]}</Badge>
              </li>
            ))}
          </ul>
        )}</Loaded>
      </section>
    </div>
  );
}

export default function Presences() {
  const { role } = useAuth().user!;
  const lead = role !== 'employe';
  type View = 'equipe' | 'mois' | 'moi' | 'heures' | 'pointeuse';
  const allowed: View[] = lead ? ['equipe', 'mois', 'moi', 'heures', ...(role === 'admin_rh' ? ['pointeuse' as const] : [])] : ['moi', 'heures'];
  const [view, setView] = useState<View>(useStartView(allowed));
  return (
    <>
      <PageTitle title={t('Présences')} subtitle={t('Présences, retards et absences')}>
        <Segmented value={view} onChange={setView} options={lead ? [
          ['equipe', t('Feuille du jour')], ['mois', t('Heures du mois')], ['moi', t('Mon pointage')], ['heures', t('Heures sup.')],
          ...(role === 'admin_rh' ? [['pointeuse', t('Pointeuse')] as ['pointeuse', string]] : []),
        ] : [['moi', t('Mon pointage')], ['heures', t('Heures sup.')]]} />
      </PageTitle>
      {view === 'equipe' ? <TeamSheet /> : view === 'mois' ? <MonthHours /> : view === 'pointeuse' ? <Timeclock />
        : view === 'heures' ? <Overtime /> : <MyMonth />}
    </>
  );
}
