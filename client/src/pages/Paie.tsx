import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, download, type PayDetail, type PayItem, type PayLine, type PayRow } from '../api';
import { useAuth } from '../auth';
import Icon from '../components/Icon';
import PayrollSettingsForm from '../components/PayrollSettingsForm';
import { Alert, Avatar, Badge, Empty, Loaded, Modal, PageTitle, Segmented } from '../components/ui';
import { monthName, shiftMonth, today } from '../format';

const money = (value: number, currency: string) =>
  `${new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 3 }).format(value)} ${currency}`;

function PdfButton({ employeeId, month, label = 'PDF' }: { employeeId: string; month: string; label?: string }) {
  const get = useMutation({ mutationFn: () => download(`/payroll/${employeeId}/${month}/pdf`, `fiche-de-paie-${month}.pdf`) });
  return (
    <>
      <button type="button" className="btn-ghost" disabled={get.isPending} onClick={() => get.mutate()}>{label}</button>
      <Alert>{get.error?.message}</Alert>
    </>
  );
}

function Lines({ title, lines, currency, negative = false }: {
  title: string; lines: PayLine[]; currency: string; negative?: boolean;
}) {
  if (!lines.length) return null;
  return (
    <div>
      <h3 className="mb-1 text-sm font-extrabold text-muted">{title}</h3>
      <dl className="divide-y divide-line text-sm">
        {lines.map((l, i) => (
          <div key={i} className="flex justify-between gap-3 py-1.5">
            <dt>{l.label}{l.detail && <span className="text-muted"> · {l.detail}</span>}</dt>
            <dd className="font-semibold whitespace-nowrap">{money(negative ? -l.amount : l.amount, currency)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function Detail({ row, month, onClose }: { row: PayRow; month: string; onClose: () => void }) {
  const queryClient = useQueryClient();
  const base = `/payroll/${row.employeeId}/${month}`;
  const query = useQuery({ queryKey: ['payroll', 'detail', row.employeeId, month], queryFn: () => api<PayDetail>(base) });
  const action = useMutation({
    mutationFn: ({ path, body, method }: { path: string; body?: unknown; method: string }) => api(path, body, method),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['payroll'] }),
  });

  return (
    <Modal title={row.employee} onClose={onClose}>
      <Loaded query={query}>{({ payslip: p, validated, noSalary, items, baseSalary }) => (
        <div className="space-y-5">
          <p className="flex items-center gap-2 text-muted">
            <span className="first-letter:uppercase">{monthName(month)}</span>
            <Badge tone={validated ? 'good' : 'warn'}>{validated ? 'Validée' : 'Brouillon'}</Badge>
          </p>
          <Alert>{action.error?.message}</Alert>

          <form className="flex items-end gap-2" onSubmit={(e) => {
            e.preventDefault();
            const value = new FormData(e.currentTarget).get('baseSalary');
            action.mutate({ path: `/payroll/salary/${row.employeeId}`, body: { baseSalary: value }, method: 'PUT' });
          }}>
            <label className="block flex-1"><span className="label">Salaire de base mensuel ({p.currency})</span>
              <input key={baseSalary} className="input" name="baseSalary" type="number" min="0" step="0.001" required defaultValue={baseSalary ?? ''} />
            </label>
            <button className="btn-ghost" disabled={action.isPending}>Enregistrer</button>
          </form>
          {validated && <p className="text-sm text-muted">Cette fiche est figée : un changement ne s’appliquera qu’après annulation de la validation.</p>}

          {noSalary ? <Empty>Saisissez le salaire de base pour calculer la paie.</Empty> : (
            <>
              {!validated && p.counts.missingDays > 0 && (
                <p className="rounded-2xl bg-amber-500/20 px-4 py-3 text-sm font-semibold">
                  {p.counts.missingDays} jour(s) ouvré(s) sans saisie de présence : ils sont payés.
                </p>
              )}
              <Lines title="Rémunération" lines={p.earnings} currency={p.currency} />
              <Lines title="Cotisations salariales" lines={p.contributions} currency={p.currency} negative />
              <Lines title="Impôts" lines={p.taxes} currency={p.currency} negative />
              <Lines title="Primes non imposables" lines={p.nonTaxable} currency={p.currency} />
              <Lines title="Retenues" lines={p.deductions} currency={p.currency} negative />
              <div className="rounded-2xl bg-forest px-4 py-3 text-white">
                <p className="flex justify-between gap-3 text-lg font-extrabold"><span>Net à payer</span><span>{money(p.net, p.currency)}</span></p>
                <p className="flex justify-between gap-3 text-sm text-white/70"><span>Brut {money(p.gross, p.currency)}</span><span>Coût employeur {money(p.employerCost, p.currency)}</span></p>
              </div>
            </>
          )}

          <ItemsEditor items={items} month={month} employeeId={row.employeeId} validated={validated} action={action} />

          {!noSalary && (
            <div className="flex flex-wrap gap-2">
              <PdfButton employeeId={row.employeeId} month={month} label="Télécharger le PDF" />
              {validated ? (
                <button type="button" className="btn-danger" disabled={action.isPending}
                  onClick={() => action.mutate({ path: `${base}/validate`, method: 'DELETE' })}>Annuler la validation</button>
              ) : (
                <button type="button" className="btn-primary flex-1" disabled={action.isPending || month > today().slice(0, 7)}
                  onClick={() => action.mutate({ path: `${base}/validate`, method: 'POST' })}>Valider la fiche</button>
              )}
            </div>
          )}
        </div>
      )}</Loaded>
    </Modal>
  );
}

function ItemsEditor({ items, month, employeeId, validated, action }: {
  items: PayItem[]; month: string; employeeId: string; validated: boolean;
  action: { mutate: (v: { path: string; body?: unknown; method: string }, o?: { onSuccess: () => void }) => void; isPending: boolean };
}) {
  const [kind, setKind] = useState<'prime' | 'retenue'>('prime');
  return (
    <section className="space-y-2 rounded-2xl border border-line p-3">
      <h3 className="font-extrabold">Primes et retenues</h3>
      {items.map((item) => (
        <div key={item.id} className="flex items-center justify-between gap-2 text-sm">
          <span>
            {item.label} <span className="text-muted">· {item.kind === 'prime' ? 'Prime' : 'Retenue'}
              {item.month ? '' : ', chaque mois'}{item.kind === 'prime' && !item.taxable ? ', non imposable' : ''}</span>
          </span>
          <span className="flex items-center gap-2 font-semibold whitespace-nowrap">
            {item.amount}
            {!(validated && item.month) && (
              <button type="button" className="btn-ghost !min-h-9 !px-2" aria-label={`Supprimer ${item.label}`}
                onClick={() => action.mutate({ path: `/payroll/items/${item.id}`, method: 'DELETE' })}>
                <Icon name="close" className="size-4" />
              </button>
            )}
          </span>
        </div>
      ))}
      {!validated && (
        <form className="grid gap-2 sm:grid-cols-2" onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const data = new FormData(form);
          action.mutate({ path: '/payroll/items', method: 'POST', body: {
            employeeId, kind, label: data.get('label'), amount: data.get('amount'),
            month: data.get('recurring') ? null : month, taxable: !data.get('nonTaxable'),
          } }, { onSuccess: () => form.reset() });
        }}>
          <select className="input" aria-label="Type" value={kind} onChange={(e) => setKind(e.target.value as 'prime' | 'retenue')}>
            <option value="prime">Prime</option>
            <option value="retenue">Retenue</option>
          </select>
          <input className="input" name="label" aria-label="Libellé" placeholder="Libellé" minLength={2} maxLength={80} required />
          <input className="input" name="amount" aria-label="Montant" placeholder="Montant" type="number" min="0.001" step="0.001" required />
          <div className="flex flex-wrap items-center gap-x-4 text-sm">
            <label className="flex items-center gap-1.5"><input type="checkbox" name="recurring" />Chaque mois</label>
            {kind === 'prime' && <label className="flex items-center gap-1.5"><input type="checkbox" name="nonTaxable" />Non imposable</label>}
          </div>
          <button className="btn-ghost sm:col-span-2" disabled={action.isPending}><Icon name="plus" className="size-4" />Ajouter</button>
        </form>
      )}
    </section>
  );
}

function MonthSheet() {
  const [month, setMonth] = useState(() => today().slice(0, 7));
  const [open, setOpen] = useState<PayRow | null>(null);
  const query = useQuery({ queryKey: ['payroll', 'month', month], queryFn: () => api<PayRow[]>(`/payroll?month=${month}`) });
  return (
    <>
      <div className="mb-4 flex items-center gap-2">
        <button type="button" className="btn-ghost !min-h-10 !px-2.5" aria-label="Mois précédent" onClick={() => setMonth(shiftMonth(month, -1))}><Icon name="left" /></button>
        <span className="min-w-36 text-center font-extrabold first-letter:uppercase">{monthName(month)}</span>
        <button type="button" className="btn-ghost !min-h-10 !px-2.5" aria-label="Mois suivant" disabled={month >= today().slice(0, 7)} onClick={() => setMonth(shiftMonth(month, 1))}><Icon name="right" /></button>
      </div>
      <Loaded query={query}>{(rows) => rows.length === 0 ? <Empty>Personne à payer ce mois-là.</Empty> : (
        <ul className="card divide-y divide-line !py-1">
          {rows.map((r) => (
            <li key={r.employeeId}>
              <button type="button" className="flex w-full cursor-pointer flex-wrap items-center gap-x-3 gap-y-2 py-3 text-start" onClick={() => setOpen(r)}>
                <Avatar name={r.employee} id={r.employeeId} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-bold">{r.employee}</span>
                  <span className="block truncate text-sm text-muted">{r.jobTitle}</span>
                </span>
                {!r.noSalary && <span className="font-bold whitespace-nowrap">{money(r.net, r.currency)}</span>}
                <Badge tone={r.validated ? 'good' : r.noSalary ? 'neutral' : 'warn'}>
                  {r.validated ? 'Validée' : r.noSalary ? 'Salaire à définir' : 'Brouillon'}
                </Badge>
              </button>
            </li>
          ))}
        </ul>
      )}</Loaded>
      {open && <Detail row={open} month={month} onClose={() => setOpen(null)} />}
    </>
  );
}

function MyPayslips() {
  const { user } = useAuth();
  const query = useQuery({
    queryKey: ['payroll', 'me'],
    queryFn: () => api<{ month: string; net: number; currency: string }[]>('/payroll/me'),
  });
  return (
    <Loaded query={query}>{(rows) => rows.length === 0 ? <Empty>Aucune fiche de paie disponible pour le moment.</Empty> : (
      <ul className="card divide-y divide-line !py-1">
        {rows.map((r) => (
          <li key={r.month} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div>
              <p className="font-bold first-letter:uppercase">{monthName(r.month)}</p>
              <p className="text-sm text-muted">Net : {money(r.net, r.currency)}</p>
            </div>
            <PdfButton employeeId={user!.id} month={r.month} label="Télécharger" />
          </li>
        ))}
      </ul>
    )}</Loaded>
  );
}

export default function Paie() {
  const admin = useAuth().user!.role === 'admin_rh';
  const [view, setView] = useState<'mois' | 'moi' | 'parametres'>(admin ? 'mois' : 'moi');
  return (
    <>
      <PageTitle title="Paie" subtitle={admin ? 'Salaires, fiches de paie et taux' : 'Mes fiches de paie'}>
        {admin && <Segmented value={view} onChange={setView} options={[['mois', 'Paie du mois'], ['moi', 'Mes fiches'], ['parametres', 'Paramètres']]} />}
      </PageTitle>
      {view === 'mois' ? <MonthSheet /> : view === 'moi' ? <MyPayslips /> : <PayrollSettingsForm />}
    </>
  );
}
