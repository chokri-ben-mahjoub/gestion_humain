import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type ImportPreview, type ImportResult } from '../api';
import { period } from '../format';
import { t } from '../i18n';
import ExportButton from './ExportButton';
import { Alert } from './ui';

type Mapping = ImportPreview['mapping'];

/** Choix du fichier, vérification des colonnes, puis import. */
export default function ClockImport({ openPeople }: { openPeople: () => void }) {
  const queryClient = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const send = <T,>(source: File, mapping: Mapping | null, apply: boolean) => {
    const query = new URLSearchParams(apply ? { apply: '1' } : {});
    if (mapping) for (const [key, value] of Object.entries(mapping)) query.set(key, String(value));
    // Type neutre : le format est reconnu au contenu.
    return api<T>(`/timeclock/import?${query}`, new Blob([source], { type: 'application/octet-stream' }));
  };
  const preview = useMutation({ mutationFn: ({ source, mapping }: { source: File; mapping: Mapping | null }) => send<ImportPreview>(source, mapping, false) });
  const apply = useMutation({
    mutationFn: ({ source, mapping }: { source: File; mapping: Mapping }) => send<ImportResult>(source, mapping, true),
    onSuccess: () => { setFile(null); preview.reset(); void queryClient.invalidateQueries(); },
  });
  const [shown, setShown] = useState<ImportPreview | null>(null);
  const load = (source: File, mapping: Mapping | null) => {
    apply.reset();
    preview.mutate({ source, mapping }, { onSuccess: setShown, onError: () => { if (!mapping) setShown(null); } });
  };
  const p = file ? shown : null;
  const change = (patch: Partial<Mapping>) => { if (file && p) { setShown({ ...p, mapping: { ...p.mapping, ...patch } }); load(file, { ...p.mapping, ...patch }); } };
  const column = (i: number) => p!.headers[i] || t('Colonne {n}', { n: i + 1 });
  const columns = p?.headers.map((_, i) => <option key={i} value={i}>{column(i)}</option>);
  return (
    <div className="space-y-4">
      <section className="card max-w-2xl space-y-3">
        <h2 className="text-lg font-extrabold">{t('Importer des pointages')}</h2>
        <p className="text-sm text-muted">{t('Fichier .xlsx, .csv, .txt ou attlog.dat, 2 Mo au plus. Chaque ligne donne le numéro de la personne dans la pointeuse (ou son matricule), la date et l’heure. Un pointage déjà importé n’est pas compté deux fois.')}</p>
        <input key={file ? 'choisi' : 'vide'} className="input !py-2" type="file" aria-label={t('Fichier de pointages')} accept=".xlsx,.csv,.txt,.dat,.tsv,.xls"
          onChange={(e) => { const chosen = e.target.files?.[0]; if (chosen) { setFile(chosen); setShown(null); load(chosen, null); } }} />
        {file && <p className="text-sm font-semibold break-all">{file.name}</p>}
        <ExportButton path="/timeclock/import/template" filename="modele-pointages.xlsx" label={t('Télécharger un modèle')} />
        <Alert>{(preview.error ?? apply.error)?.message}</Alert>
        {apply.data && (
          <>
            <Alert tone="good">{t('{added} pointages ajoutés. {known} déjà connus.', { added: apply.data.added, known: apply.data.received - apply.data.added - apply.data.rejected })}</Alert>
            {apply.data.rejected > 0 && <Alert>{t('{n} pointages refusés : date impossible ou à venir.', { n: apply.data.rejected })}</Alert>}
            {apply.data.unknown > 0 && <><Alert>{t('{n} pointages attendent d’être associés à un employé.', { n: apply.data.unknown })}</Alert>
              <button type="button" className="btn-ghost" onClick={openPeople}>{t('Associer les employés')}</button></>}
          </>
        )}
      </section>
      {p && file && (
        <section className="card space-y-4">
          <h2 className="text-lg font-extrabold">{t('Vérifiez les colonnes')}</h2>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block"><span className="label">{t('Numéro ou matricule')}</span>
              <select className="input" value={p.mapping.pin} onChange={(e) => change({ pin: Number(e.target.value) })}>{columns}</select>
            </label>
            <label className="block"><span className="label">{t('Date')}</span>
              <select className="input" value={p.mapping.date} onChange={(e) => change({ date: Number(e.target.value) })}>{columns}</select>
            </label>
            <label className="block"><span className="label">{t('Ordre de la date')}</span>
              <select className="input" value={p.mapping.order} onChange={(e) => change({ order: e.target.value as Mapping['order'] })}>
                <option value="auto">{p.detectedOrder === 'mja' ? t('Automatique (mois/jour)') : t('Automatique (jour/mois)')}</option>
                <option value="jma">{t('Jour/mois/année')}</option>
                <option value="mja">{t('Mois/jour/année')}</option>
              </select>
            </label>
          </div>
          <fieldset><legend className="label">{t('Colonnes des heures (aucune si la date contient l’heure)')}</legend>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              {p.headers.map((_, i) => i !== p.mapping.pin && i !== p.mapping.date && (
                <label key={i} className="flex cursor-pointer items-center gap-2 text-sm font-semibold">
                  <input type="checkbox" className="size-5 accent-brand" checked={p.mapping.times.includes(i)}
                    onChange={(e) => change({ times: (e.target.checked ? [...p.mapping.times, i] : p.mapping.times.filter((x) => x !== i)).sort((a, b) => a - b) })} />{column(i)}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr>{p.headers.map((_, i) => <th key={i} className="px-2 py-1.5 text-start whitespace-nowrap text-muted">{column(i)}</th>)}</tr></thead>
              <tbody>{p.sample.map((row, r) => <tr key={r} className="border-t border-line">{row.map((c, i) => <td key={i} className="px-2 py-1.5 whitespace-nowrap"><bdi>{c}</bdi></td>)}</tr>)}</tbody>
            </table>
          </div>
          {p.punches > 0 && <p className="font-semibold">{t('{n} pointages pour {people} personne(s), {period}.', { n: p.punches, people: p.people, period: period(p.from!, p.to!) })}</p>}
          {p.unknownCount > 0 && <p className="text-sm text-muted">{t('Sans employé associé : {pins}. Vous pourrez les associer après l’import.', { pins: p.unknown.join(', ') + (p.unknownCount > p.unknown.length ? '…' : '') })}</p>}
          {p.beforeSince > 0 && <p className="text-sm text-muted">{t('{n} pointages sont antérieurs à la date de début du calcul : ils seront gardés, sans être calculés. Changez cette date dans les réglages si besoin.', { n: p.beforeSince })}</p>}
          {p.invalid > 0 && <Alert>{t('{n} ligne(s) illisible(s) ignorée(s), par exemple : {rows}.', { n: p.invalid, rows: p.invalidRows.join(', ') })}</Alert>}
          <button type="button" className="btn-primary w-full" disabled={!p.punches || preview.isPending || apply.isPending} onClick={() => apply.mutate({ source: file, mapping: p.mapping })}>
            {apply.isPending ? t('Import en cours…') : t('Importer {n} pointages', { n: p.punches })}
          </button>
        </section>
      )}
    </div>
  );
}
