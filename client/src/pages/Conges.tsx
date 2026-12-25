import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type Leave } from '../api';
import { useAuth } from '../auth';
import BalanceCard from '../components/BalanceCard';
import ExportButton from '../components/ExportButton';
import Holidays from '../components/Holidays';
import Icon from '../components/Icon';
import LeaveBalances from '../components/LeaveBalances';
import LeaveCard from '../components/LeaveCard';
import LeaveForm from '../components/LeaveForm';
import { Empty, Loaded, PageTitle, Segmented, useStartView } from '../components/ui';
import { today } from '../format';
import { t } from '../i18n';

export default function Conges() {
  const lead = useAuth().user!.role !== 'employe';
  const [scope, setScope] = useState<'equipe' | 'soldes' | 'miennes' | 'feries'>(useStartView(lead ? ['equipe', 'soldes', 'miennes'] : ['miennes']));
  const requests = scope === 'equipe' || scope === 'miennes';
  const [status, setStatus] = useState<'en_attente' | ''>('');
  const thisYear = Number(today().slice(0, 4));
  const [year, setYear] = useState(thisYear);
  const [creating, setCreating] = useState(false);
  const query = useQuery({
    queryKey: ['leaves', scope, status],
    queryFn: () => api<Leave[]>(`/leaves?scope=${scope}&status=${status}`),
    enabled: requests,
  });
  return (
    <>
      <PageTitle title={t('Congés')} subtitle={scope === 'equipe' ? t('Les demandes à suivre et à valider') : scope === 'soldes' ? t('Les jours restants de chaque personne') : scope === 'feries' ? t('Jours chômés et payés') : t('Mes demandes')}>
        <button type="button" className="btn-primary" onClick={() => setCreating(true)}><Icon name="plus" className="size-4" />{t('Demander un congé')}</button>
      </PageTitle>
      <div className="mb-4 flex flex-wrap gap-2">
        <Segmented value={scope} onChange={setScope} options={[
          ...(lead ? [['equipe', t('Équipe')], ['soldes', t('Soldes')]] as ['equipe' | 'soldes', string][] : []), ['miennes', t('Mes demandes')], ['feries', t('Jours fériés')],
        ]} />
        {requests && <Segmented value={status} onChange={setStatus} options={[['', t('Toutes')], ['en_attente', t('En attente')]]} />}
        {(scope === 'equipe' || scope === 'soldes') && (
          <div className="flex gap-2 sm:ms-auto">
            <select className="input !w-auto" aria-label={scope === 'soldes' ? t('Année') : t('Année à exporter')} value={year} onChange={(e) => setYear(Number(e.target.value))}>
              {[1, 0, -1, -2, -3].map((n) => <option key={n} value={thisYear + n}>{thisYear + n}</option>)}
            </select>
            {scope === 'soldes'
              ? <ExportButton key="soldes" path={`/leaves/balances/export?year=${year}`} filename={`soldes-conges-${year}.xlsx`} />
              : <ExportButton key="conges" path={`/leaves/export?year=${year}`} filename={`conges-${year}.xlsx`} />}
          </div>
        )}
      </div>
      {scope === 'feries' ? <Holidays /> : scope === 'soldes' ? <LeaveBalances year={year} /> : <div className={scope === 'miennes' ? 'grid items-start gap-4 lg:grid-cols-[20rem_1fr]' : ''}>
        {scope === 'miennes' && <BalanceCard />}
        <Loaded query={query}>{(leaves) => leaves.length === 0 ? <Empty>{t('Aucune demande.')}</Empty> : (
          <ul className={`grid items-start gap-3 ${scope === 'equipe' ? 'xl:grid-cols-2' : ''}`}>
            {leaves.map((l) => <LeaveCard key={l.id} leave={l} mine={scope === 'miennes'} />)}
          </ul>
        )}</Loaded>
      </div>}
      {creating && <LeaveForm onClose={() => setCreating(false)} />}
    </>
  );
}
