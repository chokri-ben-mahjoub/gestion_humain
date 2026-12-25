import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type Holiday } from '../api';
import { useAuth } from '../auth';
import { today, weekDate } from '../format';
import { t } from '../i18n';
import { ask } from './Confirmation';
import Icon from './Icon';
import { Alert, Empty, Loaded } from './ui';

export function useHolidays(year: number) {
  return useQuery({ queryKey: ['holidays', year], queryFn: () => api<Holiday[]>(`/holidays?year=${year}`) });
}

function Editor({ year }: { year: number }) {
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: ({ path, body }: { path: string; body: object; form?: HTMLFormElement }) => api(path, body),
    // Les soldes, le planning et la paie changent aussi.
    onSuccess: (_data, { form }) => { form?.reset(); void queryClient.invalidateQueries(); },
  });
  return (
    <section className="card space-y-4">
      <h2 className="text-lg font-extrabold">{t('Ajouter un jour férié')}</h2>
      <Alert>{save.error?.message}</Alert>
      <form className="space-y-3" onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        save.mutate({ path: '/holidays', body: Object.fromEntries(new FormData(form)), form });
      }}>
        <label className="block"><span className="label">{t('Date')}</span>
          <input key={year} className="input" type="date" name="day" required min={`${year}-01-01`} max={`${year}-12-31`} />
        </label>
        <label className="block"><span className="label">{t('Nom du jour férié')}</span>
          <input className="input" name="name" required minLength={2} maxLength={80} placeholder={t('Aïd el-Fitr')} />
        </label>
        <button className="btn-primary w-full" disabled={save.isPending}>{t('Ajouter')}</button>
      </form>
      <button type="button" className="btn-ghost w-full" disabled={save.isPending}
        onClick={() => save.mutate({ path: '/holidays/fixed', body: { year } })}>
        <Icon name="plus" className="size-4" />{t('Ajouter les fêtes à date fixe de {year}', { year })}
      </button>
      <p className="text-sm text-muted">{t('Les congés concernés sont recalculés. Les fiches de paie validées ne changent pas.')}</p>
    </section>
  );
}

/** Calendrier de l'année : consultable par tous, modifiable par les RH. */
export default function Holidays() {
  const isAdmin = useAuth().user!.role === 'admin_rh';
  const queryClient = useQueryClient();
  const [year, setYear] = useState(() => Number(today().slice(0, 4)));
  const query = useHolidays(year);
  const remove = useMutation({
    mutationFn: (day: string) => api(`/holidays/${day}`, undefined, 'DELETE'),
    onSuccess: () => queryClient.invalidateQueries(),
  });
  return (
    <div className={isAdmin ? 'grid items-start gap-4 lg:grid-cols-[20rem_1fr]' : ''}>
      {isAdmin && <Editor year={year} />}
      <section className="card">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 className="text-lg font-extrabold">{t('Jours fériés {year}', { year })}</h2>
          <div className="flex gap-2">
            <button type="button" className="btn-ghost !min-h-10 !px-2.5" aria-label={t('Année précédente')} onClick={() => setYear(year - 1)}><Icon name="left" className="size-5 rtl:rotate-180" /></button>
            <button type="button" className="btn-ghost !min-h-10 !px-2.5" aria-label={t('Année suivante')} onClick={() => setYear(year + 1)}><Icon name="right" className="size-5 rtl:rotate-180" /></button>
          </div>
        </div>
        <Alert>{remove.error?.message}</Alert>
        <Loaded query={query}>{(days) => days.length === 0 ? <Empty>{t('Aucun jour férié enregistré pour cette année.')}</Empty> : (
          <ul className="divide-y divide-line">
            {days.map((h) => (
              <li key={h.day} className={`flex items-center justify-between gap-3 py-3 ${h.day < today() ? 'text-muted' : ''}`}>
                <div className="min-w-0">
                  <p className="font-bold break-words">{t(h.name)}</p>
                  <p className="text-sm text-muted first-letter:uppercase">{weekDate(h.day)}</p>
                </div>
                {isAdmin && (
                  <button type="button" className="btn-ghost !min-h-10 !px-2.5" disabled={remove.isPending}
                    aria-label={t('Retirer {name}', { name: t(h.name) })} onClick={() => ask({ title: t('Retirer {name} ?', { name: t(h.name) }), detail: t('Les congés qui contiennent ce jour seront recomptés.'), action: t('Retirer'), run: () => remove.mutate(h.day) })}><Icon name="close" className="size-4" /></button>
                )}
              </li>
            ))}
          </ul>
        )}</Loaded>
      </section>
    </div>
  );
}
