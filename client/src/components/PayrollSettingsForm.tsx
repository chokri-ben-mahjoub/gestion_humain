import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type PayrollSettings } from '../api';
import Icon from './Icon';
import { Alert, Loaded } from './ui';

/** Les champs restent du texte pendant la saisie ; l'API convertit et contrôle. */
type Draft = PayrollSettings;

function Field({ label, value, onChange, number = true }: {
  label: string; value: string | number | null; onChange: (value: never) => void; number?: boolean;
}) {
  return (
    <label className="block"><span className="label">{label}</span>
      <input className="input" type={number ? 'number' : 'text'} step={number ? 'any' : undefined} min={number ? 0 : undefined}
        value={value ?? ''} onChange={(e) => onChange(e.target.value as never)} />
    </label>
  );
}

function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="btn-ghost !px-2.5" aria-label={label} onClick={onClick}>
      <Icon name="close" className="size-4" />
    </button>
  );
}

function Form({ initial }: { initial: Draft }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(initial);
  const save = useMutation({
    mutationFn: (body: Draft) => api('/payroll/settings', body, 'PUT'),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['payroll'] }),
  });

  const set = (patch: Partial<Draft>) => { save.reset(); setDraft({ ...draft, ...patch }); };
  const setTax = (patch: Partial<Draft['tax']>) => set({ tax: { ...draft.tax, ...patch } });
  const field = (key: keyof Draft, label: string) => (
    <Field label={label} value={draft[key] as number} onChange={(v) => set({ [key]: v })} />
  );
  const tax = (key: Exclude<keyof Draft['tax'], 'brackets'>, label: string) => (
    <Field label={label} value={draft.tax[key]} onChange={(v) => setTax({ [key]: v })} />
  );
  const company = (key: keyof Draft['company'], label: string) => (
    <Field number={false} label={label} value={draft.company[key]}
      onChange={(v) => set({ company: { ...draft.company, [key]: v } })} />
  );
  const change = <T,>(list: T[], i: number, patch: Partial<T>) => list.map((x, j) => (j === i ? { ...x, ...patch } : x));

  return (
    <form className="space-y-4" onSubmit={(e) => {
      e.preventDefault();
      // Une case vide dans le barème signifie « sans plafond ».
      const brackets = draft.tax.brackets.map((b) => ({ ...b, upTo: String(b.upTo ?? '') === '' ? null : Number(b.upTo) }));
      save.mutate({ ...draft, tax: { ...draft.tax, brackets } });
    }}>
      <section className="card space-y-3">
        <h2 className="text-lg font-extrabold">Entreprise (en-tête des fiches)</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          {company('name', 'Nom')}
          {company('address', 'Adresse')}
          {company('taxId', 'Matricule fiscal')}
          {company('socialId', 'N° employeur CNSS')}
          <Field number={false} label="Devise" value={draft.currency} onChange={(v) => set({ currency: v })} />
        </div>
      </section>

      <section className="card space-y-3">
        <h2 className="text-lg font-extrabold">Temps de travail</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          {field('monthlyDays', 'Jours payés par mois')}
          {field('monthlyHours', 'Heures payées par mois')}
          {field('dailyHours', 'Heures par jour')}
          {field('breakMinutes', 'Pause (minutes)')}
          {field('overtimeMinMinutes', 'Dépassement minimal (minutes)')}
          {field('lateDeduction', 'Retenue par retard')}
          {field('overtimeRate', 'Coefficient heures sup.')}
          {field('weekendRate', 'Coefficient week-end')}
        </div>
      </section>

      <section className="card space-y-3">
        <h2 className="text-lg font-extrabold">Cotisations sociales (% du brut)</h2>
        {draft.contributions.map((c, i) => (
          <div key={i} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2 sm:grid-cols-[2fr_1fr_1fr_auto]">
            <div className="col-span-3 sm:col-span-1">
              <Field number={false} label="Libellé" value={c.label}
                onChange={(v) => set({ contributions: change(draft.contributions, i, { label: v }) })} />
            </div>
            <Field label="Salarié %" value={c.employeeRate}
              onChange={(v) => set({ contributions: change(draft.contributions, i, { employeeRate: v }) })} />
            <Field label="Employeur %" value={c.employerRate}
              onChange={(v) => set({ contributions: change(draft.contributions, i, { employerRate: v }) })} />
            <RemoveButton label={`Retirer ${c.label}`}
              onClick={() => set({ contributions: draft.contributions.filter((_, j) => j !== i) })} />
          </div>
        ))}
        <button type="button" className="btn-ghost" onClick={() => set({
          contributions: [...draft.contributions, { label: '', employeeRate: 0, employerRate: 0 }],
        })}><Icon name="plus" className="size-4" />Ajouter une cotisation</button>
      </section>

      <section className="card space-y-3">
        <h2 className="text-lg font-extrabold">Impôt sur le revenu (montants annuels)</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          {tax('professionalRate', 'Frais professionnels %')}
          {tax('professionalCap', 'Plafond des frais')}
          {tax('solidarityRate', 'Contribution de solidarité %')}
          {tax('headOfFamily', 'Déduction chef de famille')}
          {tax('perChild', 'Déduction par enfant')}
          {tax('maxChildren', 'Enfants déductibles au plus')}
        </div>
        <p className="text-sm text-muted">Barème progressif. La dernière tranche n’a pas de plafond.</p>
        {draft.tax.brackets.map((b, i) => (
          <div key={i} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
            <Field label="Jusqu’à" value={b.upTo} onChange={(v) => setTax({ brackets: change(draft.tax.brackets, i, { upTo: v }) })} />
            <Field label="Taux %" value={b.rate} onChange={(v) => setTax({ brackets: change(draft.tax.brackets, i, { rate: v }) })} />
            <RemoveButton label={`Retirer la tranche ${i + 1}`}
              onClick={() => setTax({ brackets: draft.tax.brackets.filter((_, j) => j !== i) })} />
          </div>
        ))}
        <button type="button" className="btn-ghost" onClick={() => setTax({
          brackets: [...draft.tax.brackets, { upTo: null, rate: 0 }],
        })}><Icon name="plus" className="size-4" />Ajouter une tranche</button>
      </section>

      <Alert>{save.error?.message}</Alert>
      <Alert tone="good">{save.isSuccess && 'Paramètres enregistrés. Les fiches déjà validées ne changent pas.'}</Alert>
      <button className="btn-primary w-full" disabled={save.isPending}>Enregistrer les paramètres</button>
    </form>
  );
}

export default function PayrollSettingsForm() {
  const query = useQuery({
    queryKey: ['payroll', 'settings'],
    queryFn: () => api<PayrollSettings>('/payroll/settings'),
    // Un rafraîchissement ne doit pas écraser une saisie en cours.
    refetchOnWindowFocus: false,
  });
  return <Loaded query={query}>{(settings) => <Form initial={settings} />}</Loaded>;
}
