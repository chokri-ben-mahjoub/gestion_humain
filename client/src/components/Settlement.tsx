import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type Settlement as Data } from '../api';
import { departureReasons, fullDate } from '../format';
import { locale, t } from '../i18n';
import ExportButton from './ExportButton';
import { ask } from './Confirmation';
import { Alert, Loaded } from './ui';

const url = (id: string) => `/payroll/settlement/${id}`;

function Form({ employeeId, data }: { employeeId: string; data: Data }) {
  const queryClient = useQueryClient();
  const { saved, proposal: p, currency } = data;
  const [severance, setSeverance] = useState(String(saved?.severance ?? p.severance));
  const save = useMutation({
    mutationFn: (body?: object) => api(url(employeeId), body, body ? 'PUT' : 'DELETE'),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['payroll'] }),
  });
  const figure = (value: number) => new Intl.NumberFormat(locale).format(value);
  return (
    <form className="space-y-3" onSubmit={(e) => {
      e.preventDefault();
      const form = new FormData(e.currentTarget);
      save.mutate({
        leaveDays: form.get('leaveDays'), noticeMonths: form.get('noticeMonths'), severance,
        severanceTaxable: !form.get('exempt'),
      });
    }}>
      <Alert>{save.error?.message}</Alert>
      <label className="block"><span className="label">{t('Jours de congé non pris à payer')}</span>
        <input className="input" name="leaveDays" type="number" min={0} max={365} step="0.01" required defaultValue={saved?.leaveDays ?? p.leaveDays} />
        <span className="mt-1 block text-sm text-muted">{t('Cette année : {accrued} jour(s) acquis, {taken} pris. Ajoutez les jours reportés des années précédentes.', { accrued: figure(p.accrued), taken: figure(p.taken) })}</span>
      </label>
      <label className="block"><span className="label">{t('Préavis non effectué (mois)')}</span>
        <input className="input" name="noticeMonths" type="number" min={0} max={24} step="0.01" required defaultValue={saved?.noticeMonths ?? 0} />
        <span className="mt-1 block text-sm text-muted">{data.reason === 'demission' ? t('Démission : retenu sur le net.') : t('Payé par l’entreprise. Laissez 0 si le préavis a été travaillé.')}</span>
      </label>
      <label className="block"><span className="label">{t('Indemnité de départ ({currency})', { currency })}</span>
        <input className="input" type="number" min={0} step="0.001" required value={severance} onChange={(e) => setSeverance(e.target.value)} />
        <span className="mt-1 block text-sm text-muted">{p.severance > 0
          ? t('Proposition pour {n} mois de service, selon les paramètres de paie. Mettez 0 en cas de faute grave.', { n: p.months })
          : t('{n} mois de service. Rien n’est proposé pour ce motif ou ce contrat.', { n: p.months })}</span>
      </label>
      {Number(severance) > 0 && (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="exempt" className="mt-0.5 size-5 shrink-0 accent-brand" defaultChecked={saved ? !saved.severanceTaxable : false} />
          <span>{t('Indemnité de départ sans cotisations ni impôt (à vérifier avec votre comptable)')}</span>
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        {saved && <button type="button" className="btn-danger" disabled={save.isPending} onClick={() => ask({ title: t('Retirer le solde de tout compte ?'), detail: t('Les montants saisis seront effacés de la fiche.'), action: t('Retirer'), run: () => save.mutate(undefined) })}>{t('Retirer le solde')}</button>}
        <button className="btn-primary flex-1" disabled={save.isPending}>{saved ? t('Mettre à jour le solde') : t('Ajouter à cette fiche')}</button>
      </div>
      {saved && <p className="text-sm text-muted">{t('Les montants sont dans la fiche ci-dessous. Validez-la pour obtenir le reçu à signer.')}</p>}
    </form>
  );
}

/** Solde de tout compte, sur la fiche du mois de départ. */
export default function Settlement({ employeeId, validated }: { employeeId: string; validated: boolean }) {
  const query = useQuery({ queryKey: ['payroll', 'settlement', employeeId], queryFn: () => api<Data>(url(employeeId)) });
  return (
    <section className="space-y-3 rounded-2xl border border-line p-3">
      <h3 className="font-extrabold">{t('Solde de tout compte')}</h3>
      <Loaded query={query}>{(data) => (
        <>
          <p className="text-sm text-muted">{t('Départ le {date} : {reason}', { date: fullDate(data.date), reason: departureReasons[data.reason] })}</p>
          {!validated ? <Form key={JSON.stringify(data)} employeeId={employeeId} data={data} />
            : data.saved ? <ReceiptButton employeeId={employeeId} />
              : <p className="text-sm">{t('Annulez la validation de cette fiche pour préparer le solde.')}</p>}
        </>
      )}</Loaded>
    </section>
  );
}

export function ReceiptButton({ employeeId }: { employeeId: string }) {
  return <ExportButton path={`${url(employeeId)}/pdf`} filename="solde-de-tout-compte.pdf" label={t('Reçu pour solde de tout compte')} />;
}
