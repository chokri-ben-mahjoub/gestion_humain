import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type MonthSummary } from '../api';
import { duration, monthName, shiftMonth, today } from '../format';
import { t } from '../i18n';
import ExportButton from './ExportButton';
import Icon from './Icon';
import { Avatar, Badge, Empty, Loaded } from './ui';

/** Heures, retards et absences du mois, par personne. */
export default function MonthHours() {
  const [month, setMonth] = useState(() => today().slice(0, 7));
  const query = useQuery({ queryKey: ['attendance', 'summary', month], queryFn: () => api<MonthSummary[]>(`/attendance/summary?month=${month}`) });
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <button type="button" className="btn-ghost !min-h-10 !px-2.5" aria-label={t('Mois précédent')} onClick={() => setMonth(shiftMonth(month, -1))}><Icon name="left" className="size-5 rtl:rotate-180" /></button>
        <button type="button" className="btn-ghost !min-h-10 !px-2.5" aria-label={t('Mois suivant')} onClick={() => setMonth(shiftMonth(month, 1))}><Icon name="right" className="size-5 rtl:rotate-180" /></button>
        <h2 className="text-lg font-extrabold first-letter:uppercase">{monthName(month)}</h2>
        <span className="ms-auto"><ExportButton path={`/attendance/export?month=${month}`} filename={`presences-${month}.xlsx`} /></span>
      </div>
      <Loaded query={query}>{(people) => people.length === 0 ? <Empty>{t('Aucune saisie ce mois-ci.')}</Empty> : (
        <ul className="card divide-y divide-line !py-1">
          {people.map((p) => (
            <li key={p.employeeId} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
              <Avatar name={p.employee} id={p.employeeId} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-bold">{p.employee}</p>
                <p className="text-sm text-muted">{t('{n} jour(s) travaillé(s)', { n: p.days })}{p.early > 0 && ` · ${t('Départs anticipés : {n} min', { n: p.early })}`}</p>
              </div>
              {p.incomplete > 0 && <Badge tone="warn">{t('{n} à vérifier', { n: p.incomplete })}</Badge>}
              {p.lateDays > 0 && <Badge tone="warn">{t('{n} retard(s)', { n: p.lateDays })}{p.late > 0 && ` · ${duration(p.late)}`}</Badge>}
              {p.absent > 0 && <Badge tone="bad">{t('{n} absence(s)', { n: p.absent })}</Badge>}
              <span className="font-display text-lg font-extrabold whitespace-nowrap">{duration(p.worked)}</span>
            </li>
          ))}
        </ul>
      )}</Loaded>
    </>
  );
}
