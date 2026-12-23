import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, download, type CnssDeclaration } from '../api';
import { format, money, today } from '../format';
import { t } from '../i18n';
import ExportButton from './ExportButton';
import Icon from './Icon';
import { Alert, Empty, Loaded } from './ui';

const monthShort = format({ month: 'long' });

/** Trimestre « 2026-T1 » décalé de `by`. */
function shiftQuarter(quarter: string, by: number): string {
  const index = Number(quarter.slice(0, 4)) * 4 + Number(quarter.slice(-1)) - 1 + by;
  return `${Math.floor(index / 4)}-T${(index % 4) + 1}`;
}

/** Trimestre en cours, ou le précédent en début de trimestre : c'est celui qu'on déclare. */
function startQuarter(): string {
  const [year, month] = today().split('-').map(Number) as [number, number];
  return shiftQuarter(`${year}-T${Math.ceil(month / 3)}`, -1);
}

/** Déclaration trimestrielle des salaires à la CNSS, d'après les fiches validées. */
export default function Cnss() {
  const [quarter, setQuarter] = useState(startQuarter);
  const query = useQuery({ queryKey: ['payroll', 'cnss', quarter], queryFn: () => api<CnssDeclaration>(`/payroll/cnss?quarter=${quarter}`) });
  const pdf = useMutation({ mutationFn: () => download(`/payroll/cnss/pdf?quarter=${quarter}`, `cnss-${quarter}.pdf`) });
  const title = t('{n}e trimestre {year}', { n: quarter.slice(-1), year: quarter.slice(0, 4) });
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-ghost !min-h-10 !px-2.5" aria-label={t('Trimestre précédent')} onClick={() => setQuarter(shiftQuarter(quarter, -1))}><Icon name="left" className="size-5 rtl:rotate-180" /></button>
        <h2 className="min-w-44 text-center text-lg font-extrabold">{title}</h2>
        <button type="button" className="btn-ghost !min-h-10 !px-2.5" aria-label={t('Trimestre suivant')} onClick={() => setQuarter(shiftQuarter(quarter, 1))}><Icon name="right" className="size-5 rtl:rotate-180" /></button>
        <span className="ms-auto flex flex-wrap gap-2">
          <ExportButton path={`/payroll/cnss/export?quarter=${quarter}`} filename={`cnss-${quarter}.xlsx`} />
          <button type="button" className="btn-ghost" disabled={pdf.isPending} onClick={() => pdf.mutate()}><Icon name="download" className="size-4" />{t('PDF')}</button>
        </span>
      </div>
      <Alert>{pdf.error?.message}</Alert>
      <Loaded query={query}>{(d) => {
        const missing = d.lines.filter((l) => !l.socialSecurity).length;
        return (
          <>
            {!d.company.socialId && <Alert>{t('Renseignez le numéro employeur CNSS dans les paramètres de paie.')}</Alert>}
            {missing > 0 && <Alert>{t('{n} personne(s) sans numéro CNSS : complétez leur fiche, puis revalidez la paie.', { n: missing })}</Alert>}
            {d.pending.length > 0 && (
              <div className="rounded-2xl bg-amber-500/20 px-4 py-3 text-sm font-semibold text-amber-900 dark:text-amber-200">
                <p>{t('Fiches à valider, absentes de la déclaration :')}</p>
                <p className="font-normal">{d.pending.map((p) => `${p.name} (${monthShort(`${p.month}-01`)})`).join(', ')}</p>
              </div>
            )}
            {d.lines.length === 0 ? <Empty>{t('Aucune fiche validée ce trimestre.')}</Empty> : (
              <section className="card overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-line text-muted">
                      <th scope="col" className="py-2 text-start">{t('N° CNSS')}</th>
                      <th scope="col" className="py-2 text-start">{t('Nom et prénom')}</th>
                      <th scope="col" className="py-2 text-start">{t('N° CIN')}</th>
                      {d.months.map((m) => <th key={m} scope="col" className="px-2 py-2 text-end first-letter:uppercase">{monthShort(`${m}-01`)}</th>)}
                      <th scope="col" className="py-2 text-end">{t('Total')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {d.lines.map((l) => (
                      <tr key={l.employeeId}>
                        <td className="py-2"><bdi>{l.socialSecurity ?? <span className="font-semibold text-red-700 dark:text-red-300">{t('à renseigner')}</span>}</bdi></td>
                        <td className="py-2 font-bold">{l.name}</td>
                        <td className="py-2"><bdi>{l.nationalId ?? '—'}</bdi></td>
                        {l.months.map((v, i) => <td key={i} className="whitespace-nowrap px-2 py-2 text-end">{v === null ? '—' : money(v)}</td>)}
                        <td className="whitespace-nowrap py-2 text-end font-bold">{money(l.total)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-line font-extrabold">
                      <td className="py-2" colSpan={3}>{t('{n} assuré(s)', { n: d.lines.length })}</td>
                      {d.totals.months.map((v, i) => <td key={i} className="whitespace-nowrap px-2 py-2 text-end">{money(v)}</td>)}
                      <td className="whitespace-nowrap py-2 text-end">{money(d.totals.salaries)}</td>
                    </tr>
                  </tfoot>
                </table>
              </section>
            )}
            {d.contributions.length > 0 && (
              <section className="card space-y-2">
                <h3 className="text-lg font-extrabold">{t('Cotisations du trimestre')}</h3>
                <ul className="divide-y divide-line">
                  {d.contributions.map((c) => (
                    <li key={c.label} className="flex flex-wrap items-center justify-between gap-2 py-2">
                      <span className="font-bold">{c.label}</span>
                      <span className="text-sm text-muted">{t('Salarié {a} · Employeur {b}', { a: money(c.employee), b: money(c.employer) })}</span>
                      <b>{money(c.total)}</b>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <p className="text-sm text-muted">{t('Établie à partir des fiches de paie validées. Vérifiez les montants avant de les reporter sur la déclaration de la CNSS.')}</p>
          </>
        );
      }}</Loaded>
    </div>
  );
}
