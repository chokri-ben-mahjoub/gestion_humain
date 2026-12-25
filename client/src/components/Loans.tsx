import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type Employee, type Loan } from '../api';
import { fullDate, leaveStatuses, loanKinds, money, monthName, today } from '../format';
import { t } from '../i18n';
import { ask } from './Confirmation';
import Icon from './Icon';
import { Alert, Avatar, Badge, Empty, Loaded, Modal, type Tone } from './ui';

const tone: Record<Loan['status'], Tone> = { en_attente: 'warn', approuve: 'info', refuse: 'bad', annule: 'neutral' };

export function useLoans(scope: 'miennes' | 'toutes', enabled = true) {
  return useQuery({ queryKey: ['payroll', 'loans', scope], queryFn: () => api<Loan[]>(`/loans?scope=${scope}`), enabled });
}

function RequestForm({ admin, onClose }: { admin: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const people = useQuery({ queryKey: ['employees', '', '', 'actifs'], queryFn: () => api<Employee[]>('/employees'), enabled: admin });
  const create = useMutation({
    mutationFn: (body: object) => api('/loans', body),
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: ['payroll'] }); onClose(); },
  });
  return (
    <Modal title={t('Nouvelle demande d’avance ou de prêt')} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => {
        e.preventDefault();
        create.mutate(Object.fromEntries(new FormData(e.currentTarget)));
      }}>
        <Alert>{create.error?.message}</Alert>
        {admin && (
          <label className="block"><span className="label">{t('Personne')}</span>
            <select className="input" name="employeeId" required defaultValue="">
              <option value="" disabled>{t('Choisir une personne')}</option>
              {people.data?.map((p) => <option key={p.id} value={p.id}>{p.firstName} {p.lastName}</option>)}
            </select>
          </label>
        )}
        <div className="grid grid-cols-2 gap-3">
          <label className="block"><span className="label">{t('Type')}</span>
            <select className="input" name="kind">
              {Object.entries(loanKinds).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          <label className="block"><span className="label">{t('Montant')}</span>
            <input className="input" name="amount" type="number" min="0.001" step="0.001" inputMode="decimal" required />
          </label>
        </div>
        <label className="block"><span className="label">{t('Motif (facultatif)')}</span>
          <textarea className="input py-2.5" name="reason" rows={3} maxLength={300} />
        </label>
        <p className="text-sm text-muted">{admin
          ? t('Pour un prêt déjà en cours, saisissez seulement le reste à payer.')
          : t('Les RH fixent la mensualité, retenue ensuite sur votre salaire.')}</p>
        <button className="btn-primary w-full" disabled={create.isPending}>{t('Envoyer la demande')}</button>
      </form>
    </Modal>
  );
}

/** Mensualité et premier mois retenu. */
function PlanFields({ loan }: { loan: Loan }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="block"><span className="label">{t('Retenue par mois')}</span>
        <input className="input" name="installment" type="number" min="0.001" max={loan.amount} step="0.001" inputMode="decimal" required
          defaultValue={loan.installment ?? (loan.kind === 'avance' ? loan.amount : '')} />
      </label>
      <label className="block"><span className="label">{t('Premier mois retenu')}</span>
        <input className="input" name="firstMonth" type="month" required pattern="\d{4}-\d{2}" placeholder="AAAA-MM"
          defaultValue={loan.firstMonth ?? today().slice(0, 7)} />
      </label>
    </div>
  );
}

function LoanCard({ loan, admin }: { loan: Loan; admin: boolean }) {
  const queryClient = useQueryClient();
  const [panel, setPanel] = useState<'plan' | 'versement' | null>(null);
  const act = useMutation({
    mutationFn: ({ path, body, method }: { path: string; body?: object; method?: string }) => api(`/loans/${path}`, body, method),
    onSuccess: () => { setPanel(null); },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['payroll'] }),
  });
  const approved = loan.status === 'approuve';
  const open = approved && loan.remaining > 0;
  const repaid = loan.amount - loan.remaining;
  const left = loan.installment ? Math.ceil(loan.remaining / loan.installment - 1e-9) : 0;
  const show = (value: typeof panel) => { act.reset(); setPanel(panel === value ? null : value); };

  return (
    <li className="card space-y-3">
      <div className="flex items-start gap-3">
        {admin && <Avatar name={loan.employee} id={loan.employeeId} />}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-extrabold">{admin ? loan.employee : loanKinds[loan.kind]}</p>
            <Badge tone={approved && !open ? 'good' : tone[loan.status]}>{approved && !open ? t('Remboursé') : leaveStatuses[loan.status]}</Badge>
          </div>
          <p className="text-sm text-muted">{admin && `${loanKinds[loan.kind]} · `}<b className="text-ink">{money(loan.amount)}</b></p>
          {loan.reason && <p className="mt-2 text-sm break-words">{loan.reason}</p>}
          {loan.decidedBy && (
            <p className="mt-2 text-sm text-muted">{t('Traité par {name}', { name: loan.decidedBy })}{loan.decisionComment && ` : « ${loan.decisionComment} »`}</p>
          )}
        </div>
      </div>
      {approved && (
        <div>
          <div className="flex flex-wrap justify-between gap-x-3 text-sm">
            <span className="text-muted">{t('Remboursé : {amount}', { amount: money(repaid) })}</span>
            <span className="font-bold">{t('Reste : {amount}', { amount: money(loan.remaining) })}</span>
          </div>
          <div className="mt-1 h-2 rounded-full bg-soft"><div className="h-2 rounded-full bg-brand" style={{ width: `${(repaid / loan.amount) * 100}%` }} /></div>
          {open && (
            <p className="mt-2 text-sm text-muted">
              {t('{amount} par mois à partir de {month}, encore {n} mois', { amount: money(loan.installment!), month: monthName(loan.firstMonth!), n: left })}
            </p>
          )}
        </div>
      )}
      {loan.repayments.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer font-semibold text-brand-strong">{t('Remboursements ({n})', { n: loan.repayments.length })}</summary>
          <ul className="mt-1 divide-y divide-line">
            {loan.repayments.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3 py-1.5">
                <span className="text-muted">{r.month ? t('Paie de {month}', { month: monthName(r.month) }) : t('Versement du {date}', { date: fullDate(r.day) })}</span>
                <span className="flex items-center gap-2 font-semibold whitespace-nowrap">{money(r.amount)}
                  {admin && !r.month && (
                    <button type="button" className="btn-ghost !min-h-9 !px-2" aria-label={t('Supprimer le versement')} disabled={act.isPending}
                      onClick={() => ask({ title: t('Supprimer ce versement ?'), detail: t('{amount} s’ajouteront au reste à rembourser.', { amount: money(r.amount) }), action: t('Supprimer'), run: () => act.mutate({ path: `repayments/${r.id}`, method: 'DELETE' }) })}><Icon name="close" className="size-4" /></button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
      <Alert>{act.error?.message}</Alert>
      {admin && loan.canDecide && (
        <form className="space-y-3" onSubmit={(e) => {
          e.preventDefault();
          act.mutate({ path: `${loan.id}/decision`, body: { ...Object.fromEntries(new FormData(e.currentTarget)), decision: 'approuve' } });
        }}>
          <PlanFields loan={loan} />
          <input className="input" name="comment" placeholder={t('Commentaire (facultatif)')} aria-label={t('Commentaire')} maxLength={300} />
          <div className="grid grid-cols-2 gap-2">
            <button type="button" className="btn-danger" disabled={act.isPending} onClick={(e) => {
              const comment = new FormData(e.currentTarget.form!).get('comment');
              ask({ title: t('Refuser cette demande ?'), detail: `${loan.employee} · ${money(loan.amount)} — ${t('La décision est définitive et ne pourra pas être modifiée.')}`, action: t('Refuser'),
                run: () => act.mutate({ path: `${loan.id}/decision`, body: { decision: 'refuse', comment } }) });
            }}><Icon name="close" className="size-4" />{t('Refuser')}</button>
            <button className="btn-primary" disabled={act.isPending}><Icon name="check" className="size-4" />{t('Accorder')}</button>
          </div>
        </form>
      )}
      {admin && open && (
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-ghost" aria-expanded={panel === 'plan'} onClick={() => show('plan')}>{t('Modifier la mensualité')}</button>
          <button type="button" className="btn-ghost" aria-expanded={panel === 'versement'} onClick={() => show('versement')}>{t('Versement direct')}</button>
          {repaid === 0 && (
            <button type="button" className="btn-danger" disabled={act.isPending}
              onClick={() => ask({ title: t('Annuler cet accord ?'), detail: t('La demande sera marquée comme annulée.'), action: t('Annuler l’accord'), run: () => act.mutate({ path: `${loan.id}/cancel`, body: {} }) })}>
              {t('Annuler l’accord')}
            </button>
          )}
        </div>
      )}
      {panel === 'plan' && (
        <form className="space-y-3 rounded-2xl bg-soft p-4" onSubmit={(e) => {
          e.preventDefault();
          act.mutate({ path: `${loan.id}/plan`, body: Object.fromEntries(new FormData(e.currentTarget)), method: 'PUT' });
        }}>
          <PlanFields loan={loan} />
          <button className="btn-primary w-full" disabled={act.isPending}>{t('Enregistrer')}</button>
        </form>
      )}
      {panel === 'versement' && (
        <form className="space-y-3 rounded-2xl bg-soft p-4" onSubmit={(e) => {
          e.preventDefault();
          act.mutate({ path: `${loan.id}/repayments`, body: Object.fromEntries(new FormData(e.currentTarget)) });
        }}>
          <label className="block"><span className="label">{t('Montant versé hors paie')}</span>
            <input className="input" name="amount" type="number" min="0.001" max={loan.remaining} step="0.001" inputMode="decimal" required defaultValue={loan.remaining} />
          </label>
          <button className="btn-primary w-full" disabled={act.isPending}>{t('Enregistrer')}</button>
        </form>
      )}
      {!admin && loan.status === 'en_attente' && (
        <button type="button" className="btn-ghost" disabled={act.isPending}
          onClick={() => ask({ title: t('Annuler cette demande ?'), detail: t('Pour la reprendre, il faudra en créer une nouvelle.'), action: t('Annuler la demande'), run: () => act.mutate({ path: `${loan.id}/cancel`, body: {} }) })}>{t('Annuler la demande')}</button>
      )}
    </li>
  );
}

/** Demandes et remboursements : toutes pour les RH, les siennes pour les autres. */
export default function Loans({ admin }: { admin: boolean }) {
  const [creating, setCreating] = useState(false);
  const query = useLoans(admin ? 'toutes' : 'miennes');
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-muted">{t('Les mensualités sont retenues à la validation de chaque fiche de paie.')}</p>
        <button type="button" className="btn-primary" onClick={() => setCreating(true)}><Icon name="plus" className="size-4" />{t('Nouvelle demande')}</button>
      </div>
      <Loaded query={query}>{(loans) => loans.length === 0 ? <Empty>{t('Aucune avance ni aucun prêt.')}</Empty> : (
        <ul className="grid items-start gap-3 xl:grid-cols-2">{loans.map((l) => <LoanCard key={l.id} loan={l} admin={admin} />)}</ul>
      )}</Loaded>
      {creating && <RequestForm admin={admin} onClose={() => setCreating(false)} />}
    </>
  );
}
