import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type Leave } from '../api';
import { useHolidays } from '../components/Holidays';
import Icon from '../components/Icon';
import { Empty, Loaded, PageTitle } from '../components/ui';
import { leaveTypes, monthName, period, shiftMonth, today } from '../format';
import { t } from '../i18n';

export default function Planning() {
  const [month, setMonth] = useState(() => today().slice(0, 7));
  const query = useQuery({ queryKey: ['calendar', month], queryFn: () => api<Leave[]>(`/leaves/calendar?month=${month}`) });
  const holidays = new Map(useHolidays(Number(month.slice(0, 4))).data?.map((h) => [h.day, t(h.name)]));
  const count = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
  const days = Array.from({ length: count }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
  const weekend = (day: string) => [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());
  const shade = (day: string) => (holidays.has(day) ? 'bg-sky-500/20' : weekend(day) ? 'bg-soft' : '');

  return (
    <>
      <PageTitle title={t('Planning des absences')} subtitle={monthName(month)}>
        <button type="button" className="btn-ghost" aria-label={t('Mois précédent')} onClick={() => setMonth(shiftMonth(month, -1))}><Icon name="left" className="size-5 rtl:rotate-180" /></button>
        <button type="button" className="btn-ghost" onClick={() => setMonth(today().slice(0, 7))}>{t('Ce mois')}</button>
        <button type="button" className="btn-ghost" aria-label={t('Mois suivant')} onClick={() => setMonth(shiftMonth(month, 1))}><Icon name="right" className="size-5 rtl:rotate-180" /></button>
      </PageTitle>
      <Loaded query={query}>{(leaves) => {
        const people = [...new Map(leaves.map((l) => [l.employeeId, l.employee]))];
        if (!people.length) return <Empty>{t('Aucune absence prévue ce mois-ci.')}</Empty>;
        return (
          <>
            <div className="card relative overflow-x-auto !p-0">
              <table className="w-full border-separate border-spacing-0 text-center text-xs">
                <thead>
                  <tr>
                    <th scope="col" className="sticky start-0 z-10 bg-surface p-3 text-start text-sm">{t('Personne')}</th>
                    {days.map((d) => (
                      <th scope="col" key={d} title={holidays.get(d)} className={`min-w-7 py-3 font-bold ${d === today() ? 'text-brand-strong underline' : 'text-muted'} ${shade(d)}`}>{Number(d.slice(8))}{holidays.has(d) && <span className="sr-only"> {holidays.get(d)}</span>}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {people.map(([id, name]) => (
                    <tr key={id}>
                      <th scope="row" className="sticky start-0 z-10 max-w-32 truncate border-t border-line bg-surface p-3 text-start text-sm font-semibold sm:max-w-52">{name}</th>
                      {days.map((d) => {
                        const leave = !weekend(d) && !holidays.has(d) && leaves.find((l) => l.employeeId === id && l.startDate <= d && d <= l.endDate);
                        return (
                          <td key={d} title={holidays.get(d)} className={`border-t border-line px-px ${shade(d)}`}>
                            {leave && (
                              <span title={`${name} : ${leaveTypes[leave.type]}, ${period(leave.startDate, leave.endDate)}${leave.status === 'en_attente' ? ` ${t('(en attente)')}` : ''}`}
                                className={`block h-6 rounded-md ${leave.status === 'approuve' ? 'bg-brand' : 'border-2 border-dashed border-amber-500 bg-amber-500/20'}`}>
                                <span className="sr-only">{leave.status === 'approuve' ? t('Absent') : t('Demande en attente')}</span>
                              </span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-sm font-semibold text-muted">
              <span className="flex items-center gap-2"><i className="size-4 rounded bg-brand" />{t('Congé approuvé')}</span>
              <span className="flex items-center gap-2"><i className="size-4 rounded border-2 border-dashed border-amber-500 bg-amber-500/20" />{t('En attente')}</span>
              <span className="flex items-center gap-2"><i className="size-4 rounded bg-sky-500/20" />{t('Férié')}</span>
            </div>
          </>
        );
      }}</Loaded>
    </>
  );
}
