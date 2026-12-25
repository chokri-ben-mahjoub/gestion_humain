import { useQuery } from '@tanstack/react-query';
import { api, type TeamBalance } from '../api';
import { t } from '../i18n';
import { Empty, Loaded } from './ui';

/** Soldes de congés payés de l'équipe, ou de toute l'entreprise pour les RH. */
export default function LeaveBalances({ year }: { year: number }) {
  const query = useQuery({ queryKey: ['balance', 'equipe', year], queryFn: () => api<TeamBalance[]>(`/leaves/balances?year=${year}`) });
  return (
    <Loaded query={query}>{(rows) => rows.length === 0 ? <Empty>{t('Personne à afficher pour cette année.')}</Empty> : (
      <div className="space-y-3">
        <section className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-muted">
                <th scope="col" className="py-2 text-start">{t('Employé')}</th>
                <th scope="col" className="hidden px-2 py-2 text-start sm:table-cell">{t('Service')}</th>
                <th scope="col" className="px-2 py-2 text-end">{t('Droit annuel')}</th>
                <th scope="col" className="px-2 py-2 text-end">{t('Pris')}</th>
                <th scope="col" className="px-2 py-2 text-end">{t('En attente')}</th>
                <th scope="col" className="py-2 text-end">{t('Restant')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((b) => (
                <tr key={b.employeeId}>
                  <th scope="row" className="py-2 text-start font-bold">{b.employee}</th>
                  <td className="hidden px-2 py-2 sm:table-cell">{b.department ?? '—'}</td>
                  <td className="px-2 py-2 text-end">{b.allowance}</td>
                  <td className="px-2 py-2 text-end">{b.taken}</td>
                  <td className="px-2 py-2 text-end">{b.pending}</td>
                  <td className={`py-2 text-end font-extrabold ${b.remaining <= 0 ? 'text-red-700 dark:text-red-300' : ''}`}><bdi>{b.remaining}</bdi></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <p className="text-sm text-muted">{t('Congés payés, en jours ouvrés. Restant = droit annuel − pris − en attente.')}</p>
      </div>
    )}</Loaded>
  );
}
