import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, download, type PayDetail, type PayItem, type PayLine, type PayRow } from '../api';
import { useAuth } from '../auth';
import Cnss from '../components/Cnss';
import ExportButton from '../components/ExportButton';
import Expenses, { useExpenses } from '../components/Expenses';
import { ask } from '../components/Confirmation';
import Icon from '../components/Icon';
import Loans, { useLoans } from '../components/Loans';
import PayrollSettingsForm from '../components/PayrollSettingsForm';
import Settlement, { ReceiptButton } from '../components/Settlement';
import { Alert, Avatar, Badge, Empty, Loaded, Panel, PageTitle, Segmented, useStartView } from '../components/ui';
import { monthName, shiftMonth, today } from '../format';
import { locale, t } from '../i18n';

const money = (value: number, currency: string) =>
  `${new Intl.NumberFormat(locale, { minimumFractionDigits: 3 }).format(value)} ${currency}`;

function PdfButton({ employeeId, month, label = t('PDF') }: { employeeId: string; month: string; label?: string }) {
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
            <dt>{t(l.label)}{l.detail && <span className="text-muted"> · {l.detail}</span>}</dt>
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

  const [tab, setTab] = useState('fiche');
  const data = query.data;
  return (
    <Panel size="large" title={row.employee} onClose={onClose}
      tabs={{
        value: tab, onChange: setTab,
        options: [['fiche', t('Fiche de paie')], ['salaire', t('Salaire et primes')],
          ...(data?.lastPayslip && !data.noSalary ? [['solde', t('Solde de tout compte')] as [string, string]] : [])],
      }}
      footer={data && !data.noSalary && (
        <>
          <div className="w-full rounded-2xl bg-forest px-4 py-2.5 text-white">
            <p className="flex justify-between gap-3 text-lg font-extrabold"><span>{t('Net à payer')}</span><span>{money(data.payslip.net, data.payslip.currency)}</span></p>
            <p className="flex justify-between gap-3 text-sm text-white/70"><span>{t('Brut')} {money(data.payslip.gross, data.payslip.currency)}</span><span>{t('Coût employeur')} {money(data.payslip.employerCost, data.payslip.currency)}</span></p>
          </div>
          <PdfButton employeeId={row.employeeId} month={month} label={t('Télécharger le PDF')} />
          {data.validated ? (
            <button type="button" className="btn-danger" disabled={action.isPending}
              onClick={() => ask({ title: t('Annuler la validation ?'), detail: t('{name}, {month} : la fiche redevient un brouillon et n’est plus visible par la personne.', { name: row.employee, month: monthName(month) }), action: t('Annuler la validation'), run: () => action.mutate({ path: `${base}/validate`, method: 'DELETE' }) })}>{t('Annuler la validation')}</button>
          ) : (
            <button type="button" className="btn-primary flex-1" disabled={action.isPending || month > today().slice(0, 7)}
              onClick={() => ask({ safe: true, title: t('Valider la fiche de paie ?'), detail: t('{name}, {month} : les montants seront figés et la fiche visible par la personne.', { name: row.employee, month: monthName(month) }), action: t('Valider la fiche'), run: () => action.mutate({ path: `${base}/validate`, method: 'POST' }) })}>{t('Valider la fiche')}</button>
          )}
        </>
      )}>
      <Loaded query={query}>{({ payslip: p, validated, noSalary, items, baseSalary, loanBalance = 0, lastPayslip }) => (
        <div className="space-y-4">
          <p className="flex items-center gap-2 text-muted">
            <span className="first-letter:uppercase">{monthName(month)}</span>
            <Badge tone={validated ? 'good' : 'warn'}>{validated ? t('Validée') : t('Brouillon')}</Badge>
          </p>
          <Alert>{action.error?.message}</Alert>

          <div className="space-y-4" hidden={tab !== 'salaire' && !(noSalary && tab === 'fiche')}>
            <form className="flex items-end gap-2" onSubmit={(e) => {
              e.preventDefault();
              const value = new FormData(e.currentTarget).get('baseSalary');
              action.mutate({ path: `/payroll/salary/${row.employeeId}`, body: { baseSalary: value }, method: 'PUT' });
            }}>
              <label className="block flex-1"><span className="label">{t('Salaire de base mensuel ({currency})', { currency: p.currency })}</span>
                <input key={baseSalary} className="input" name="baseSalary" type="number" min="0" step="0.001" required defaultValue={baseSalary ?? ''} />
              </label>
              <button className="btn-ghost" disabled={action.isPending}>{t('Enregistrer')}</button>
            </form>
            {validated && <p className="text-sm text-muted">{t('Cette fiche est figée : un changement ne s’appliquera qu’après annulation de la validation.')}</p>}
          </div>
          {lastPayslip && !noSalary && <div hidden={tab !== 'solde'}><Settlement employeeId={row.employeeId} validated={validated} /></div>}

          <div className="space-y-4" hidden={tab !== 'fiche'}>
            {noSalary ? <Empty>{t('Saisissez le salaire de base pour calculer la paie.')}</Empty> : (
              <>
                {!validated && lastPayslip && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-amber-500/20 px-4 py-3 text-sm font-semibold">
                    <p className="flex-1 basis-60">{t('Dernière fiche avant le départ : préparez d’abord le solde de tout compte.')}</p>
                    <button type="button" className="btn-ghost !min-h-9" onClick={() => setTab('solde')}>{t('Préparer le solde')}</button>
                  </div>
                )}
                {!validated && p.counts.missingDays > 0 && (
                  <p className="rounded-2xl bg-amber-500/20 px-4 py-3 text-sm font-semibold">
                    {t('{n} jour(s) ouvré(s) sans saisie de présence : ils sont payés.', { n: p.counts.missingDays })}
                  </p>
                )}
                <Lines title={t('Rémunération')} lines={p.earnings} currency={p.currency} />
                <Lines title={t('Cotisations salariales')} lines={p.contributions} currency={p.currency} negative />
                <Lines title={t('Impôts')} lines={p.taxes} currency={p.currency} negative />
                <Lines title={t('Primes non imposables')} lines={p.nonTaxable} currency={p.currency} />
                <Lines title={t('Retenues')} lines={p.deductions} currency={p.currency} negative />
                <Lines title={t('Remboursement de frais')} lines={p.reimbursements ?? []} currency={p.currency} />
                {loanBalance > 0 && (
                  <p className={`rounded-2xl px-4 py-3 text-sm font-semibold ${lastPayslip ? 'bg-red-500/15 text-red-800 dark:text-red-200' : 'bg-soft'}`}>
                    {t('Avances et prêts : reste dû après cette fiche {amount}', { amount: money(loanBalance, p.currency) })}
                    {lastPayslip && <><br />{t('Dernière paie avant le départ : ajustez la mensualité ou enregistrez un versement direct.')}</>}
                  </p>
                )}
              </>
            )}
          </div>
          <div hidden={tab !== 'salaire'}><ItemsEditor items={items} month={month} employeeId={row.employeeId} validated={validated} action={action} /></div>
        </div>
      )}</Loaded>
    </Panel>
  );
}

function ItemsEditor({ items, month, employeeId, validated, action }: {
  items: PayItem[]; month: string; employeeId: string; validated: boolean;
  action: { mutate: (v: { path: string; body?: unknown; method: string }, o?: { onSuccess: () => void }) => void; isPending: boolean };
}) {
  const [kind, setKind] = useState<'prime' | 'retenue'>('prime');
  return (
    <section className="space-y-2 rounded-2xl border border-line p-3">
      <h3 className="font-extrabold">{t('Primes et retenues')}</h3>
      {items.map((item) => (
        <div key={item.id} className="flex items-center justify-between gap-2 text-sm">
          <span>
            {item.label} <span className="text-muted">· {item.kind === 'prime' ? t('Prime') : t('Retenue')}
              {item.month ? '' : ` · ${t('Chaque mois')}`}{item.kind === 'prime' && !item.taxable ? ` · ${t('Non imposable')}` : ''}</span>
          </span>
          <span className="flex items-center gap-2 font-semibold whitespace-nowrap">
            {item.amount}
            {!(validated && item.month) && (
              <button type="button" className="btn-ghost !min-h-9 !px-2" aria-label={t('Supprimer {name}', { name: item.label })}
                onClick={() => ask({ title: t('Supprimer {name} ?', { name: item.label }), detail: item.month ? undefined : t('Cette ligne revient chaque mois : elle disparaîtra de toutes les fiches non validées.'), action: t('Supprimer'), run: () => action.mutate({ path: `/payroll/items/${item.id}`, method: 'DELETE' }) })}>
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
          <select className="input" aria-label={t('Type')} value={kind} onChange={(e) => setKind(e.target.value as 'prime' | 'retenue')}>
            <option value="prime">{t('Prime')}</option>
            <option value="retenue">{t('Retenue')}</option>
          </select>
          <input className="input" name="label" aria-label={t('Libellé')} placeholder={t('Libellé')} minLength={2} maxLength={80} required />
          <input className="input" name="amount" aria-label={t('Montant')} placeholder={t('Montant')} type="number" min="0.001" step="0.001" required />
          <div className="flex flex-wrap items-center gap-x-4 text-sm">
            <label className="flex items-center gap-1.5"><input type="checkbox" name="recurring" />{t('Chaque mois')}</label>
            {kind === 'prime' && <label className="flex items-center gap-1.5"><input type="checkbox" name="nonTaxable" />{t('Non imposable')}</label>}
          </div>
          <button className="btn-ghost sm:col-span-2" disabled={action.isPending}><Icon name="plus" className="size-4" />{t('Ajouter')}</button>
        </form>
      )}
    </section>
  );
}

function MonthSheet() {
  const [month, setMonth] = useState(() => today().slice(0, 7));
  const [open, setOpen] = useState<PayRow | null>(null);
  const query = useQuery({ queryKey: ['payroll', 'month', month], queryFn: () => api<PayRow[]>(`/payroll?month=${month}`) });
  const queryClient = useQueryClient();
  const validateAll = useMutation({
    mutationFn: () => api<{ validated: number }>('/payroll/validate', { month }),
    // Une partie des fiches a pu être validée avant une erreur.
    onSettled: () => queryClient.invalidateQueries(),
  });
  const change = (step: number) => { validateAll.reset(); setMonth(shiftMonth(month, step)); };
  const ready = query.data?.filter((r) => r.ready) ?? [];
  const missing = ready.filter((r) => r.missingDays).length;
  const confirm = () => ask({
    title: t('Valider {n} fiches de paie ?', { n: ready.length }),
    detail: [t('Chaque personne recevra sa fiche. Les départs du mois restent à valider un par un.'),
      missing && t('{n} fiches ont des jours sans présence saisie : ils seront payés.', { n: missing }),
      month === today().slice(0, 7) && t('Le mois n’est pas terminé.')].filter(Boolean).join(' '),
    action: t('Valider'), safe: true, run: () => validateAll.mutate(),
  });
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <button type="button" className="btn-ghost !min-h-10 !px-2.5" aria-label={t('Mois précédent')} onClick={() => change(-1)}><Icon name="left" /></button>
        <span className="min-w-36 text-center font-extrabold first-letter:uppercase">{monthName(month)}</span>
        <button type="button" className="btn-ghost !min-h-10 !px-2.5" aria-label={t('Mois suivant')} disabled={month >= today().slice(0, 7)} onClick={() => change(1)}><Icon name="right" /></button>
        <div className="ms-auto flex flex-wrap gap-2">
          {ready.length > 0 && (
            <button type="button" className="btn-primary" disabled={validateAll.isPending} onClick={confirm}>{t('Tout valider ({n})', { n: ready.length })}</button>
          )}
          {query.data?.some((r) => r.validated) && (
            <>
              <ExportButton path={`/payroll/bulletins?month=${month}`} filename={`fiches-de-paie-${month}.pdf`} label={t('Toutes les fiches')} />
              <ExportButton path={`/payroll/comptable?month=${month}`} filename={`dossier-comptable-${month}.xlsx`} label={t('Dossier comptable')} />
            </>
          )}
          <ExportButton path={`/payroll/export?month=${month}`} filename={`paie-${month}.xlsx`} />
        </div>
      </div>
      <div className="mb-4 empty:hidden">
        <Alert>{validateAll.error?.message}</Alert>
        <Alert tone="good">{validateAll.isSuccess && t('{n} fiches validées.', { n: validateAll.data.validated })}</Alert>
      </div>
      <Loaded query={query}>{(rows) => rows.length === 0 ? <Empty>{t('Personne à payer ce mois-là.')}</Empty> : (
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
                  {r.validated ? t('Validée') : r.noSalary ? t('Salaire à définir') : t('Brouillon')}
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
    queryFn: () => api<{ month: string; net: number; currency: string; settlement?: boolean }[]>('/payroll/me'),
  });
  return (
    <Loaded query={query}>{(rows) => rows.length === 0 ? <Empty>{t('Aucune fiche de paie disponible pour le moment.')}</Empty> : (
      <ul className="card divide-y divide-line !py-1">
        {rows.map((r) => (
          <li key={r.month} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div>
              <p className="font-bold first-letter:uppercase">{monthName(r.month)}</p>
              <p className="text-sm text-muted">{t('Net')} : {money(r.net, r.currency)}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              {r.settlement && <ReceiptButton employeeId={user!.id} />}
              <PdfButton employeeId={user!.id} month={r.month} label={t('Télécharger')} />
            </div>
          </li>
        ))}
      </ul>
    )}</Loaded>
  );
}

export default function Paie() {
  const admin = useAuth().user!.role === 'admin_rh';
  const [view, setView] = useState<'mois' | 'avances' | 'frais' | 'cnss' | 'moi' | 'mesAvances' | 'mesFrais' | 'parametres'>(
    useStartView(admin ? ['mois', 'avances', 'frais', 'cnss', 'moi', 'mesAvances', 'mesFrais'] : ['moi', 'mesAvances', 'mesFrais']));
  const pending = useLoans('toutes', admin).data?.filter((l) => l.status === 'en_attente').length;
  const pendingExpenses = useExpenses('toutes', admin).data?.filter((x) => x.status === 'en_attente').length;
  return (
    <>
      <PageTitle title={t('Paie')} subtitle={admin ? t('Salaires, fiches de paie et taux') : t('Mes fiches de paie')}>
        <Segmented value={view} onChange={setView} options={admin
          ? [['mois', t('Paie du mois')], ['avances', pending ? t('Avances et prêts ({n})', { n: pending }) : t('Avances et prêts')],
            ['frais', pendingExpenses ? t('Notes de frais ({n})', { n: pendingExpenses }) : t('Notes de frais')],
            ['cnss', t('Déclaration CNSS')], ['moi', t('Mes fiches')], ['mesAvances', t('Mes avances')], ['mesFrais', t('Mes frais')],
            ['parametres', t('Paramètres')]]
          : [['moi', t('Mes fiches')], ['mesAvances', t('Mes avances')], ['mesFrais', t('Mes frais')]]} />
      </PageTitle>
      {view === 'mois' && <MonthSheet />}
      {view === 'avances' && <Loans key="toutes" admin />}
      {view === 'cnss' && <Cnss />}
      {view === 'moi' && <MyPayslips />}
      {view === 'mesAvances' && <Loans key="miennes" admin={false} />}
      {view === 'frais' && <Expenses key="toutes" admin />}
      {view === 'mesFrais' && <Expenses key="miennes" admin={false} />}
      {view === 'parametres' && <PayrollSettingsForm />}
    </>
  );
}
