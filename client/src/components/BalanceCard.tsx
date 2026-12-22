import { useQuery } from '@tanstack/react-query';
import { api, type Balance } from '../api';
import { Loaded } from './ui';
import { t } from '../i18n';

export default function BalanceCard() {
  const query = useQuery({ queryKey: ['balance'], queryFn: () => api<Balance>('/leaves/balance') });
  return (
    <Loaded query={query}>{(b) => (
      <section className="card !border-transparent !bg-forest text-white">
        <p className="text-sm font-bold text-white/75">{t('Mon solde de congés payés')}</p>
        <p className="mt-1 font-display text-5xl font-extrabold text-lime">{b.remaining}<span className="text-lg text-white/75"> {t('/ {n} jours', { n: b.allowance })}</span></p>
        <div className="mt-3 h-2 rounded-full bg-white/15">
          <div className="h-2 rounded-full bg-lime" style={{ width: `${b.allowance ? Math.max(0, b.remaining / b.allowance) * 100 : 0}%` }} />
        </div>
        <p className="mt-2 text-sm text-white/75">{t('{taken} jour(s) pris · {pending} en attente', { taken: b.taken, pending: b.pending })}</p>
      </section>
    )}</Loaded>
  );
}
