import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type Contract, type ContractType, type Departure } from '../api';
import { contractReasons, contracts as types, departureReasons, fullDate, today } from '../format';
import { t } from '../i18n';
import { ask } from './Confirmation';
import ExportButton from './ExportButton';
import Icon from './Icon';
import { Alert, Badge, Loaded } from './ui';

/** Type, fin et essai d'un contrat ; partagé avec la création d'un employé, qui nomme les champs autrement. */
export function ContractFields({ contract, names = { type: 'type', endDate: 'endDate', trialEnd: 'trialEnd', reason: 'reason' } }: {
  contract?: Contract; /** Sans `reason`, le motif du CDD n'est pas demandé. */
  names?: { type: string; endDate: string; trialEnd: string; reason?: string };
}) {
  const [type, setType] = useState<ContractType>(contract?.type ?? 'cdi');
  const fixed = type === 'cdd' || type === 'stage';
  return (
    <>
      <label className="block"><span className="label">{t('Contrat')}</span>
        <select className="input" name={names.type} value={type} onChange={(e) => setType(e.target.value as ContractType)}>
          {Object.entries(types).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      <label className="block"><span className="label">{fixed ? t('Fin du contrat') : t('Fin du contrat (facultatif)')}</span>
        <input className="input" type="date" name={names.endDate} required={fixed} defaultValue={contract?.endDate ?? ''} />
      </label>
      {/* Interdit dans un CDD depuis mai 2025 ; un essai déjà enregistré reste visible pour être retiré. */}
      {(type !== 'cdd' || contract?.trialEnd) && (
        <label className="block"><span className="label">{t('Fin de l’essai (facultatif)')}</span>
          <input className="input" type="date" name={names.trialEnd} defaultValue={contract?.trialEnd ?? ''} />
        </label>
      )}
      {names.reason && type === 'cdd' && (
        <>
          <label className="block"><span className="label">{t('Motif du CDD')}</span>
            <select className="input" name={names.reason} defaultValue={contract?.reason ?? ''}>
              <option value="">{t('À préciser')}</option>
              {Object.entries(contractReasons).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          <label className="block"><span className="label">{t('Précisions sur le motif')}</span>
            <input className="input" name="reasonDetail" maxLength={300} placeholder={t('Personne remplacée, commande, saison…')} defaultValue={contract?.reasonDetail ?? ''} />
          </label>
        </>
      )}
    </>
  );
}

/** Ce qui figure sur le contrat à signer, en plus des dates. */
function DocumentFields({ contract }: { contract?: Contract }) {
  return (
    <fieldset className="space-y-3">
      <legend className="font-extrabold">{t('Contrat à signer')}</legend>
      <p className="text-sm text-muted">{t('Facultatif. Sans saisie, le poste et le salaire d’un contrat en cours viennent de la fiche ; le reste est à compléter à la main.')}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block"><span className="label">{t('Poste')}</span>
          <input className="input" name="jobTitle" maxLength={300} defaultValue={contract?.jobTitle ?? ''} />
        </label>
        <label className="block"><span className="label">{t('Rémunération brute par mois')}</span>
          <input className="input" name="salary" type="number" min="0" step="0.001" defaultValue={contract?.salary ?? ''} />
        </label>
        <label className="block"><span className="label">{t('Lieu de travail')}</span>
          <input className="input" name="workplace" maxLength={300} defaultValue={contract?.workplace ?? ''} />
        </label>
        <label className="block"><span className="label">{t('Heures par semaine')}</span>
          <input className="input" name="weeklyHours" type="number" min="1" max="48" step="0.5" defaultValue={contract?.weeklyHours ?? ''} />
        </label>
      </div>
      <label className="block"><span className="label">{t('Clauses particulières')}</span>
        <textarea className="input" name="clauses" rows={3} maxLength={3000} defaultValue={contract?.clauses ?? ''} />
      </label>
    </fieldset>
  );
}

const dates = (c: Contract) => (c.endDate
  ? t('Du {start} au {end}', { start: fullDate(c.startDate), end: fullDate(c.endDate) })
  : t('Depuis le {start}', { start: fullDate(c.startDate) }));

/** Historique des contrats et départ : modifiable par les RH, en lecture pour la personne. */
export default function Contracts({ employeeId, editable = false }: { employeeId: string; editable?: boolean }) {
  const queryClient = useQueryClient();
  const [edited, setEdited] = useState<Contract | 'nouveau' | 'depart' | null>(null);
  const query = useQuery({
    queryKey: ['contracts', employeeId],
    queryFn: () => api<{ contracts: Contract[]; departure: Departure | null }>(`/contracts/employee/${employeeId}`),
  });
  const save = useMutation({
    mutationFn: ({ path, body, method }: { path: string; body?: object; method: string }) => api(`/contracts/${path}`, body, method),
    // La liste, les échéances et la paie changent aussi.
    onSuccess: () => { setEdited(null); void queryClient.invalidateQueries(); },
  });
  const open = (value: typeof edited) => { save.reset(); setEdited(value); };
  const contract = edited !== null && typeof edited === 'object' ? edited : undefined;

  return (
    <div className="space-y-3">
      <Alert>{save.error?.message}</Alert>
      <Loaded query={query}>{({ contracts, departure }) => (
        <>
          {contracts.length === 0 && <p className="text-sm text-muted">{t('Aucun contrat enregistré.')}</p>}
          <ul className="divide-y divide-line">
            {contracts.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-3 py-2.5">
                <div className="min-w-44 flex-1 text-sm">
                  <p className="flex flex-wrap items-center gap-2 font-semibold">{types[c.type]}
                    {c.startDate <= today() && (!c.endDate || c.endDate >= today()) && <Badge tone="good">{t('En cours')}</Badge>}
                  </p>
                  <p className="text-muted">{dates(c)}</p>
                  {c.trialEnd && <p className="text-muted">{t('Essai jusqu’au {date}', { date: fullDate(c.trialEnd) })}</p>}
                  {c.reason && <p className="text-muted">{contractReasons[c.reason]}</p>}
                  {c.note && <p className="break-words text-muted">{c.note}</p>}
                </div>
                {editable && (
                  <div className="flex flex-wrap items-center gap-2">
                    <ExportButton path={`/contracts/${c.id}/pdf`} filename={`contrat-${c.type}.pdf`} label={t('Contrat PDF')} />
                    <button type="button" className="btn-ghost !min-h-10 !px-2.5" aria-label={t('Modifier le contrat')} onClick={() => open(c)}><Icon name="edit" className="size-4" /></button>
                    {contracts.length > 1 && (
                      <button type="button" className="btn-danger !min-h-10" disabled={save.isPending}
                        onClick={() => ask({ title: t('Supprimer ce contrat ?'), detail: `${types[c.type]} — ${dates(c)}`, action: t('Supprimer'), run: () => save.mutate({ path: c.id, method: 'DELETE' }) })}>
                        {t('Supprimer')}
                      </button>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
          {departure && (
            <p className="rounded-2xl bg-amber-500/20 px-4 py-3 text-sm font-semibold">
              {t('Départ le {date} : {reason}', { date: fullDate(departure.date), reason: departureReasons[departure.reason] })}
            </p>
          )}
          {editable && edited === null && (
            <div className="grid gap-2 sm:grid-cols-2">
              <button type="button" className="btn-ghost" onClick={() => open('nouveau')}><Icon name="plus" className="size-4" />{t('Nouveau contrat')}</button>
              <button type="button" className="btn-ghost" onClick={() => open('depart')}>{departure ? t('Modifier le départ') : t('Enregistrer un départ')}</button>
            </div>
          )}
          {(contract || edited === 'nouveau') && (
            <form key={contract?.id} className="space-y-3 rounded-2xl bg-soft p-4" onSubmit={(e) => {
              e.preventDefault();
              const body = Object.fromEntries(new FormData(e.currentTarget));
              save.mutate(contract ? { path: contract.id, body, method: 'PUT' } : { path: `employee/${employeeId}`, body, method: 'POST' });
            }}>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block"><span className="label">{t('Début du contrat')}</span>
                  <input className="input" type="date" name="startDate" required defaultValue={contract?.startDate ?? today()} />
                </label>
                <ContractFields contract={contract} />
              </div>
              <label className="block"><span className="label">{t('Note')}</span>
                <input className="input" name="note" maxLength={300} defaultValue={contract?.note ?? ''} />
              </label>
              <DocumentFields contract={contract} />
              {!contract && <p className="text-sm text-muted">{t('Un contrat sans date de fin s’arrête la veille du nouveau.')}</p>}
              <div className="grid grid-cols-2 gap-2">
                <button type="button" className="btn-ghost" onClick={() => open(null)}>{t('Annuler')}</button>
                <button className="btn-primary" disabled={save.isPending}>{t('Enregistrer')}</button>
              </div>
            </form>
          )}
          {edited === 'depart' && (
            <form className="space-y-3 rounded-2xl bg-soft p-4" onSubmit={(e) => {
              e.preventDefault();
              save.mutate({ path: `employee/${employeeId}/departure`, body: Object.fromEntries(new FormData(e.currentTarget)), method: 'PUT' });
            }}>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block"><span className="label">{t('Dernier jour travaillé')}</span>
                  <input className="input" type="date" name="date" required defaultValue={departure?.date ?? today()} />
                </label>
                <label className="block"><span className="label">{t('Motif')}</span>
                  <select className="input" name="reason" defaultValue={departure?.reason ?? 'demission'}>
                    {Object.entries(departureReasons).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                  </select>
                </label>
              </div>
              <p className="text-sm text-muted">{t('La paie s’arrête à cette date. Le compte reste ouvert : désactivez-le après le départ.')} {t('Le solde de tout compte se prépare dans Paie, sur la fiche du mois de départ.')}</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className="btn-ghost flex-1" onClick={() => open(null)}>{t('Annuler')}</button>
                {departure && (
                  <button type="button" className="btn-danger" disabled={save.isPending}
                    onClick={() => ask({ title: t('Retirer le départ ?'), detail: t('La paie de cette personne reprendra et son solde de tout compte sera effacé.'), action: t('Retirer'), run: () => save.mutate({ path: `employee/${employeeId}/departure`, body: { date: '' }, method: 'PUT' }) })}>{t('Retirer le départ')}</button>
                )}
                <button className="btn-primary flex-1" disabled={save.isPending}>{t('Enregistrer')}</button>
              </div>
            </form>
          )}
        </>
      )}</Loaded>
    </div>
  );
}
