import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type Timeclock as Data, type TimeclockSettings } from '../api';
import { today } from '../format';
import { t } from '../i18n';
import ClockDevices from './ClockDevices';
import ClockImport from './ClockImport';
import ClockPeople from './ClockPeople';
import ClockShifts from './ClockShifts';
import { Alert, Loaded, Segmented } from './ui';

const modes: [TimeclockSettings['mode'], string, string][] = [
  ['aucune', t('Non, pas de pointeuse'), t('Chacun pointe dans l’application ; les responsables corrigent à la main.')],
  ['fichier', t('Oui, mais j’importe ses fichiers Excel ou CSV'), t('Exportez le fichier de la pointeuse ou de son logiciel, puis importez-le ici.')],
  ['appareils', t('Oui, connectée à l’application'), t('Les pointages arrivent seuls. L’import de fichiers reste possible.')],
];

export function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-start gap-3 font-semibold">
      <input type="checkbox" className="mt-0.5 size-5 shrink-0 accent-brand" checked={checked} onChange={(e) => onChange(e.target.checked)} />{label}
    </label>
  );
}

function Settings({ initial }: { initial: TimeclockSettings }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(initial);
  const save = useMutation({
    mutationFn: (body: TimeclockSettings) => api('/timeclock/settings', body, 'PUT'),
    onSuccess: () => queryClient.invalidateQueries(),
  });
  const set = (patch: Partial<TimeclockSettings>) => { save.reset(); setDraft({ ...draft, ...patch }); };
  const on = draft.mode !== 'aucune';
  return (
    <form className="card max-w-2xl space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(draft); }}>
      <label className="block"><span className="label">{t('Avez-vous une pointeuse ?')}</span>
        <select className="input" value={draft.mode} onChange={(e) => set({ mode: e.target.value as TimeclockSettings['mode'] })}>
          {modes.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
        <span className="mt-1.5 block text-sm text-muted">{modes.find(([key]) => key === draft.mode)![2]}</span>
      </label>
      <label className="block"><span className="label">{t('Pointage dans l’application')}</span>
        <select className="input" value={draft.appClock} onChange={(e) => set({ appClock: e.target.value as TimeclockSettings['appClock'] })}>
          <option value="tous">{t('Autorisé pour tous')}</option>
          <option value="teletravail">{t('Télétravail seulement')}</option>
          <option value="aucun">{t('Désactivé')}</option>
        </select>
      </label>
      {on && (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block"><span className="label">{t('Calculer à partir du')}</span>
              <input className="input" type="date" required max={today()} value={draft.since} onChange={(e) => set({ since: e.target.value })} />
            </label>
            <label className="block"><span className="label">{t('Ignorer un second pointage avant (minutes)')}</span>
              <input className="input" type="number" min={0} max={60} required value={draft.duplicateMinutes} onChange={(e) => set({ duplicateMinutes: e.target.value as never })} />
            </label>
          </div>
          <label className="block"><span className="label">{t('Calcul des heures')}</span>
            <select className="input" value={draft.pairing} onChange={(e) => set({ pairing: e.target.value as TimeclockSettings['pairing'] })}>
              <option value="premier_dernier">{t('Du premier au dernier pointage, moins la pause de l’horaire')}</option>
              <option value="paires">{t('Entrées et sorties : les pauses sont pointées')}</option>
            </select>
          </label>
          <Check label={t('Compter le temps avant l’heure de début')} checked={draft.countEarly} onChange={(countEarly) => set({ countEarly })} />
          <Check label={t('Marquer absent qui n’a pas pointé un jour travaillé')} checked={draft.markAbsent} onChange={(markAbsent) => set({ markAbsent })} />
          <p className="text-sm text-muted">{t('Une absence sans congé est retenue sur la paie. Aucune n’est marquée un jour où la pointeuse n’a envoyé aucun pointage.')}</p>
        </>
      )}
      <Alert>{save.error?.message}</Alert>
      <Alert tone="good">{save.isSuccess && t('Paramètres enregistrés.')}</Alert>
      <button className="btn-primary w-full" disabled={save.isPending}>{t('Enregistrer')}</button>
    </form>
  );
}

type View = 'reglages' | 'appareils' | 'employes' | 'horaires' | 'import';

/** Réglages de la pointeuse, réservés aux RH. */
export default function Timeclock() {
  const [view, setView] = useState<View>('reglages');
  const query = useQuery({
    queryKey: ['timeclock'], queryFn: () => api<Data>('/timeclock'),
    // L'état des appareils se met à jour pendant qu'on les branche.
    refetchInterval: view === 'appareils' ? 15_000 : false,
  });
  return (
    <Loaded query={query}>{(data) => {
      const { mode } = data.settings;
      const options: [View, string][] = [
        ['reglages', t('Réglages')],
        ...(mode === 'appareils' ? [['appareils', t('Appareils')] as [View, string]] : []),
        ...(mode !== 'aucune' ? [['employes', t('Employés')] as [View, string]] : []),
        ['horaires', t('Horaires')],
        ...(mode !== 'aucune' ? [['import', t('Import Excel/CSV')] as [View, string]] : []),
      ];
      const shown = options.some(([key]) => key === view) ? view : 'reglages';
      return (
        <div className="space-y-4">
          <Segmented value={shown} onChange={setView} options={options} />
          {shown === 'reglages' && <Settings initial={data.settings} />}
          {shown === 'appareils' && <ClockDevices data={data} openImport={() => setView('import')} />}
          {shown === 'employes' && <ClockPeople shifts={data.shifts} />}
          {shown === 'horaires' && <ClockShifts shifts={data.shifts} automatic={mode !== 'aucune'} />}
          {shown === 'import' && <ClockImport openPeople={() => setView('employes')} />}
        </div>
      );
    }}</Loaded>
  );
}
