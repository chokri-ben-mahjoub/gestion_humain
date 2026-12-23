import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type Leave } from '../api';
import { useAuth, useOpenPage } from '../auth';
import BalanceCard from '../components/BalanceCard';
import Icon from '../components/Icon';
import LeaveCard from '../components/LeaveCard';
import LeaveForm from '../components/LeaveForm';
import PointageCard from '../components/PointageCard';
import { Empty, Loaded, PageTitle } from '../components/ui';
import { today, weekDate } from '../format';
import { t } from '../i18n';

export default function Accueil() {
  const { user } = useAuth();
  const open = useOpenPage();
  const leavesOpen = open('conges');
  const [creating, setCreating] = useState(false);
  const leaves = useQuery({ queryKey: ['leaves', 'miennes', ''], queryFn: () => api<Leave[]>('/leaves?scope=miennes'), enabled: leavesOpen });
  return (
    <>
      <PageTitle title={t('Bonjour, {name}', { name: user!.firstName })} subtitle={weekDate(today())}>
        {leavesOpen && <button type="button" className="btn-primary" onClick={() => setCreating(true)}><Icon name="plus" className="size-4" />{t('Demander un congé')}</button>}
      </PageTitle>
      <div className="grid gap-4 md:grid-cols-2">{open('presences') && <PointageCard />}{leavesOpen && <BalanceCard />}</div>
      {leavesOpen && <h2 className="mt-8 mb-3 text-lg font-extrabold">{t('Mes dernières demandes')}</h2>}
      {leavesOpen && <Loaded query={leaves}>{(list) => list.length === 0 ? <Empty>{t('Aucune demande pour le moment.')}</Empty> : (
        <ul className="grid gap-3 lg:grid-cols-2">{list.slice(0, 4).map((l) => <LeaveCard key={l.id} leave={l} mine />)}</ul>
      )}</Loaded>}
      {creating && <LeaveForm onClose={() => setCreating(false)} />}
    </>
  );
}
