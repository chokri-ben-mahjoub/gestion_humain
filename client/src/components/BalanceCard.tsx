import { useQuery } from '@tanstack/react-query';
import { api, type Balance } from '../api';
import { Loaded } from './ui';

export default function BalanceCard() {
  const query = useQuery({ queryKey: ['balance'], queryFn: () => api<Balance>('/leaves/balance') });
  return (
    <Loaded query={query}>{(b) => (
      <section className="card !border-transparent !bg-forest text-white">
        <p className="text-sm font-bold text-white/75">Mon solde de congés payés</p>
        <p className="mt-1 font-display text-5xl font-extrabold text-lime">{b.remaining}<span className="text-lg text-white/75"> / {b.allowance} jours</span></p>
        <div className="mt-3 h-2 rounded-full bg-white/15">
          <div className="h-2 rounded-full bg-lime" style={{ width: `${b.allowance ? Math.max(0, b.remaining / b.allowance) * 100 : 0}%` }} />
        </div>
        <p className="mt-2 text-sm text-white/75">{b.taken} jour(s) pris · {b.pending} en attente</p>
      </section>
    )}</Loaded>
  );
}
