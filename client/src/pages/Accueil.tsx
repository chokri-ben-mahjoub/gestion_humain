import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type Leave } from '../api';
import { useAuth } from '../auth';
import BalanceCard from '../components/BalanceCard';
import Icon from '../components/Icon';
import LeaveCard from '../components/LeaveCard';
import LeaveForm from '../components/LeaveForm';
import PointageCard from '../components/PointageCard';
import { Empty, Loaded, PageTitle } from '../components/ui';
import { today, weekDate } from '../format';

export default function Accueil() {
  const { user } = useAuth();
  const [creating, setCreating] = useState(false);
  const leaves = useQuery({ queryKey: ['leaves', 'miennes', ''], queryFn: () => api<Leave[]>('/leaves?scope=miennes') });
  return (
    <>
      <PageTitle title={`Bonjour, ${user!.firstName}`} subtitle={weekDate(today())}>
        <button type="button" className="btn-primary" onClick={() => setCreating(true)}><Icon name="plus" className="size-4" />Demander un congé</button>
      </PageTitle>
      <div className="grid gap-4 md:grid-cols-2"><PointageCard /><BalanceCard /></div>
      <h2 className="mt-8 mb-3 text-lg font-extrabold">Mes dernières demandes</h2>
      <Loaded query={leaves}>{(list) => list.length === 0 ? <Empty>Aucune demande pour le moment.</Empty> : (
        <ul className="grid gap-3 lg:grid-cols-2">{list.slice(0, 4).map((l) => <LeaveCard key={l.id} leave={l} mine />)}</ul>
      )}</Loaded>
      {creating && <LeaveForm onClose={() => setCreating(false)} />}
    </>
  );
}
