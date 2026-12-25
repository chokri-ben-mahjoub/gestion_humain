import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type Shift } from '../api';
import { today, weekName } from '../format';
import { t } from '../i18n';
import { ask } from './Confirmation';
import Icon from './Icon';
import { Check } from './Timeclock';
import { Alert, Badge, Panel } from './ui';

const WEEK = [1, 2, 3, 4, 5, 6, 7];
export const isNight = (s: Pick<Shift, 'start' | 'end'>) => s.end <= s.start;

function Form({ shift, onClose }: { shift: Shift | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Omit<Shift, 'id'>>(shift ?? {
    name: '', start: '08:00', end: '17:00', breakMinutes: 60, lateMinutes: 10, days: [1, 2, 3, 4, 5], isDefault: false,
  });
  const set = (patch: Partial<Shift>) => setDraft({ ...draft, ...patch });
  const save = useMutation({
    mutationFn: () => (shift ? api(`/timeclock/shifts/${shift.id}`, draft, 'PUT') : api('/timeclock/shifts', draft)),
    onSuccess: () => { void queryClient.invalidateQueries(); onClose(); },
  });
  return (
    <Panel size="moyen" title={shift ? shift.name : t('Ajouter un horaire')} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <label className="block"><span className="label">{t('Nom de l’horaire')}</span>
          <input className="input" required minLength={2} maxLength={60} value={draft.name} onChange={(e) => set({ name: e.target.value })} />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block"><span className="label">{t('Début')}</span><input className="input" type="time" required value={draft.start} onChange={(e) => set({ start: e.target.value })} /></label>
          <label className="block"><span className="label">{t('Fin')}</span><input className="input" type="time" required value={draft.end} onChange={(e) => set({ end: e.target.value })} /></label>
          <label className="block"><span className="label">{t('Pause (minutes)')}</span><input className="input" type="number" min={0} max={240} required value={draft.breakMinutes} onChange={(e) => set({ breakMinutes: e.target.value as never })} /></label>
          <label className="block"><span className="label">{t('Tolérance de retard (minutes)')}</span><input className="input" type="number" min={0} max={240} required value={draft.lateMinutes} onChange={(e) => set({ lateMinutes: e.target.value as never })} /></label>
        </div>
        {isNight(draft) && <p className="rounded-2xl bg-soft px-4 py-3 text-sm font-semibold">{t('Équipe de nuit : la fin est le lendemain. Les heures comptent pour le jour où le service commence.')}</p>}
        <fieldset><legend className="label">{t('Jours travaillés')}</legend>
          <div className="flex flex-wrap gap-2">
            {WEEK.map((d) => (
              <label key={d} className="btn cursor-pointer border border-line !px-3 has-checked:bg-brand has-checked:text-white has-focus-visible:ring-4 has-focus-visible:ring-brand/30">
                <input type="checkbox" className="sr-only" checked={draft.days.includes(d)}
                  onChange={(e) => set({ days: e.target.checked ? [...draft.days, d] : draft.days.filter((x) => x !== d) })} />{weekName(d)}
              </label>
            ))}
          </div>
        </fieldset>
        {!shift?.isDefault && <Check label={t('Horaire par défaut, pour qui n’en a pas d’autre')} checked={draft.isDefault} onChange={(isDefault) => set({ isDefault })} />}
        <Alert>{save.error?.message}</Alert>
        <button className="btn-primary w-full" disabled={save.isPending}>{t('Enregistrer')}</button>
      </form>
    </Panel>
  );
}

/** Horaires de travail : ils servent aux retards, aux absences et à l'équipe de nuit. */
export default function ClockShifts({ shifts, automatic }: { shifts: Shift[]; automatic: boolean }) {
  const queryClient = useQueryClient();
  const [edited, setEdited] = useState<Shift | 'nouveau' | null>(null);
  const [from, setFrom] = useState(() => `${today().slice(0, 7)}-01`);
  const remove = useMutation({ mutationFn: (id: string) => api(`/timeclock/shifts/${id}`, undefined, 'DELETE'), onSuccess: () => queryClient.invalidateQueries({ queryKey: ['timeclock'] }) });
  const redo = useMutation({ mutationFn: () => api('/timeclock/recompute', { from }), onSuccess: () => queryClient.invalidateQueries() });
  return (
    <div className="space-y-4">
      <button type="button" className="btn-primary" onClick={() => setEdited('nouveau')}><Icon name="plus" className="size-4" />{t('Ajouter un horaire')}</button>
      <Alert>{remove.error?.message}</Alert>
      <ul className="card divide-y divide-line !py-1">
        {shifts.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
            <div className="min-w-0 flex-1">
              <p className="font-bold break-words">{s.name}</p>
              <p className="text-sm text-muted"><bdi>{s.start} {t('→')} {s.end}</bdi> · {t('Pause {n} min', { n: s.breakMinutes })} · {t('Tolérance {n} min', { n: s.lateMinutes })} · {s.days.map(weekName).join(' ')}</p>
            </div>
            {isNight(s) && <Badge tone="info">{t('Nuit')}</Badge>}
            {s.isDefault && <Badge tone="good">{t('Par défaut')}</Badge>}
            <button type="button" className="btn-ghost !min-h-10 !px-2.5" aria-label={t('Modifier {name}', { name: s.name })} onClick={() => setEdited(s)}><Icon name="edit" className="size-4" /></button>
            {!s.isDefault && <button type="button" className="btn-ghost !min-h-10 !px-2.5" disabled={remove.isPending} aria-label={t('Retirer {name}', { name: s.name })} onClick={() => ask({ title: t('Supprimer {name} ?', { name: s.name }), detail: t('Cette action est définitive.'), action: t('Supprimer'), run: () => remove.mutate(s.id) })}><Icon name="close" className="size-4" /></button>}
          </li>
        ))}
      </ul>
      {automatic && (
        <form className="card max-w-2xl space-y-3" onSubmit={(e) => { e.preventDefault(); redo.mutate(); }}>
          <p className="text-sm text-muted">{t('Un horaire modifié s’applique aux sept derniers jours et aux suivants. Pour des journées plus anciennes, refaites le calcul. Les saisies à la main et les fiches de paie validées ne changent pas.')}</p>
          <div className="flex flex-wrap items-end gap-3">
            <label className="block"><span className="label">{t('Recalculer à partir du')}</span><input className="input" type="date" required max={today()} value={from} onChange={(e) => { redo.reset(); setFrom(e.target.value); }} /></label>
            <button className="btn-ghost" disabled={redo.isPending}>{t('Recalculer')}</button>
          </div>
          <Alert>{redo.error?.message}</Alert>
          <Alert tone="good">{redo.isSuccess && t('Calcul refait.')}</Alert>
        </form>
      )}
      {edited && <Form shift={edited === 'nouveau' ? null : edited} onClose={() => setEdited(null)} />}
    </div>
  );
}
