import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type ClockPerson, type Shift, type UnknownPin } from '../api';
import { fullDate, today } from '../format';
import { t } from '../i18n';
import { ask } from './Confirmation';
import Icon from './Icon';
import { Check } from './Timeclock';
import { Alert, Avatar, Badge, Loaded, Panel } from './ui';

const shiftAt = (p: ClockPerson, shifts: Shift[]) => {
  const id = p.shifts.find((s) => s.startDate <= today())?.shiftId;
  return shifts.find((s) => (id ? s.id === id : s.isDefault));
};

function Person({ person: p, shifts, onClose }: { person: ClockPerson; shifts: Shift[]; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [clockId, setClockId] = useState(p.clockId ?? '');
  const [release, setRelease] = useState(false);
  const refresh = () => queryClient.invalidateQueries();
  const number = useMutation({ mutationFn: () => api(`/timeclock/people/${p.id}/clock-id`, { clockId, release }, 'PUT'), onSuccess: () => { void refresh(); onClose(); } });
  const shift = useMutation({ mutationFn: (body: object) => api(`/timeclock/people/${p.id}/shift`, body, 'PUT'), onSuccess: refresh });
  const remove = useMutation({ mutationFn: (day: string) => api(`/timeclock/people/${p.id}/shift/${day}`, undefined, 'DELETE'), onSuccess: refresh });
  return (
    <Panel size="moyen" title={p.name} onClose={onClose}>
      <div className="space-y-6">
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); number.mutate(); }}>
          <label className="block"><span className="label">{t('Numéro dans la pointeuse')}</span>
            <input className="input" dir="ltr" maxLength={40} value={clockId} onChange={(e) => setClockId(e.target.value)} />
            <span className="mt-1.5 block text-sm text-muted">{t('Le numéro d’utilisateur (User ID) enregistré dans l’appareil. Le même pour toutes vos pointeuses.')}</span>
          </label>
          {p.clockId && clockId.trim() !== p.clockId && (
            <Check label={t('L’ancien numéro était une erreur : retirer aussi ses pointages à cette personne')} checked={release} onChange={setRelease} />
          )}
          <Alert>{number.error?.message}</Alert>
          <button className="btn-primary w-full" disabled={number.isPending}>{t('Enregistrer le numéro')}</button>
        </form>
        <form className="space-y-3 border-t border-line pt-5" onSubmit={(e) => { e.preventDefault(); shift.mutate(Object.fromEntries(new FormData(e.currentTarget))); }}>
          <h3 className="font-extrabold">{t('Horaire de travail')}</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block"><span className="label">{t('Horaire')}</span>
              <select className="input" name="shiftId" defaultValue={shiftAt(p, shifts)?.id}>
                {shifts.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.start}-{s.end})</option>)}
              </select>
            </label>
            <label className="block"><span className="label">{t('À partir du')}</span><input className="input" type="date" name="startDate" required defaultValue={today()} /></label>
          </div>
          <Alert>{(shift.error ?? remove.error)?.message}</Alert>
          <button className="btn-ghost w-full" disabled={shift.isPending}>{t('Appliquer cet horaire')}</button>
          {p.shifts.length > 0 && (
            <ul className="divide-y divide-line text-sm">
              {p.shifts.map((s) => (
                <li key={s.startDate} className="flex items-center justify-between gap-3 py-2">
                  <span>{t('{shift}, à partir du {date}', { shift: shifts.find((x) => x.id === s.shiftId)?.name ?? '—', date: fullDate(s.startDate) })}</span>
                  <button type="button" className="btn-ghost !min-h-10 !px-2.5" disabled={remove.isPending} aria-label={t('Retirer {name}', { name: fullDate(s.startDate) })} onClick={() => ask({ title: t('Retirer cet horaire ?'), detail: t('Les présences seront recalculées depuis le {date}.', { date: fullDate(s.startDate) }), action: t('Retirer'), run: () => remove.mutate(s.startDate) })}><Icon name="close" className="size-4" /></button>
                </li>
              ))}
            </ul>
          )}
          <p className="text-sm text-muted">{t('Équipes alternées : ajoutez un changement d’horaire à chaque date de rotation.')}</p>
        </form>
      </div>
    </Panel>
  );
}

function Unknown({ item: u, free }: { item: UnknownPin; free: ClockPerson[] }) {
  const queryClient = useQueryClient();
  const [person, setPerson] = useState(u.suggestion ?? '');
  const link = useMutation({ mutationFn: () => api(`/timeclock/people/${person}/clock-id`, { clockId: u.pin }, 'PUT'), onSuccess: () => queryClient.invalidateQueries() });
  return (
    <li className="space-y-2 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-48">
          <p className="font-bold break-words">{t('N° {pin}', { pin: u.pin })}{u.name && ` · ${u.name}`}</p>
          <p className="text-sm text-muted">{u.count ? t('{n} pointage(s), le dernier : {last}', { n: u.count, last: u.last! }) : t('Aucun pointage reçu')}</p>
        </div>
        <select className="input !w-auto min-w-0 flex-1 basis-48" aria-label={t('Employé pour le n° {pin}', { pin: u.pin })} value={person} onChange={(e) => setPerson(e.target.value)}>
          <option value="">{t('Choisir un employé')}</option>
          {free.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.matricule})</option>)}
        </select>
        <button type="button" className="btn-primary" disabled={!person || link.isPending} onClick={() => link.mutate()}>{t('Associer')}</button>
      </div>
      <Alert>{link.error?.message}</Alert>
    </li>
  );
}

/** Associe chaque employé à son numéro dans la pointeuse et à son horaire. */
export default function ClockPeople({ shifts }: { shifts: Shift[] }) {
  const [edited, setEdited] = useState<string | null>(null);
  const query = useQuery({ queryKey: ['timeclock', 'people'], queryFn: () => api<{ people: ClockPerson[]; unknown: UnknownPin[] }>('/timeclock/people') });
  return (
    <Loaded query={query}>{({ people, unknown }) => {
      const free = people.filter((p) => !p.clockId);
      const person = people.find((p) => p.id === edited);
      return (
        <div className="space-y-4">
          {unknown.length > 0 && (
            <section className="card">
              <h2 className="text-lg font-extrabold">{t('Numéros à associer')}</h2>
              <p className="text-sm text-muted">{t('Présents dans la pointeuse ou un fichier, sans employé. Un nom identique est proposé : vérifiez avant d’associer.')}</p>
              <ul className="mt-2 divide-y divide-line">{unknown.map((u) => <Unknown key={`${u.pin}${u.suggestion}`} item={u} free={free} />)}</ul>
            </section>
          )}
          <ul className="card divide-y divide-line !py-1">
            {people.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
                <Avatar name={p.name} id={p.id} />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-bold">{p.name}</p>
                  <p className="text-sm text-muted">{p.matricule} · {shiftAt(p, shifts)?.name}{p.lastPunch && <> · {t('Dernier pointage :')} <bdi>{p.lastPunch}</bdi></>}</p>
                </div>
                {!p.isActive && <Badge>{t('Désactivé')}</Badge>}
                {p.clockId ? <Badge tone="good">{t('N° {pin}', { pin: p.clockId })}</Badge> : <Badge>{t('Non associé')}</Badge>}
                <button type="button" className="btn-ghost !min-h-10 !px-2.5" aria-label={t('Modifier {name}', { name: p.name })} onClick={() => setEdited(p.id)}><Icon name="edit" className="size-4" /></button>
              </li>
            ))}
          </ul>
          {person && <Person key={person.id} person={person} shifts={shifts} onClose={() => setEdited(null)} />}
        </div>
      );
    }}</Loaded>
  );
}
