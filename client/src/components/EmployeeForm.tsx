import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api, type Department, type Employee } from '../api';
import { useAuth } from '../auth';
import { roles, today } from '../format';
import Contracts, { ContractFields } from './Contracts';
import Documents from './Documents';
import PhotoPicker from './PhotoPicker';
import ProfileFields from './ProfileFields';
import { ask } from './Confirmation';
import { Alert, Panel } from './ui';
import { t } from '../i18n';

/** Affiche une seule fois le mot de passe provisoire à transmettre. */
export function TemporaryPassword({ email, password, onClose }: { email: string; password: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <Panel title={t('Mot de passe provisoire')} onClose={onClose}>
      <p className="text-muted">{t('Transmettez ces identifiants à la personne. Ce mot de passe ne sera plus affiché.')}</p>
      <div className="my-4 rounded-2xl bg-soft p-4">
        <p className="text-sm font-semibold break-all">{email}</p>
        <p className="mt-1 font-mono text-2xl font-bold break-all select-all">{password}</p>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <button type="button" className="btn-ghost" onClick={() => navigator.clipboard.writeText(password).then(() => setCopied(true))}>{copied ? t('Copié') : t('Copier')}</button>
        <button type="button" className="btn-primary" onClick={onClose}>{t('Terminé')}</button>
      </div>
    </Panel>
  );
}

export default function EmployeeForm({ employee, onClose }: { employee: Employee | null; onClose: () => void }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const departments = useQuery({ queryKey: ['departments'], queryFn: () => api<Department[]>('/departments') });
  const managers = useQuery({ queryKey: ['managers'], queryFn: () => api<{ id: string; name: string }[]>('/employees/managers') });
  const [secret, setSecret] = useState<{ email: string; password: string } | null>(null);
  const [newDepartment, setNewDepartment] = useState('');
  const [departmentId, setDepartmentId] = useState(employee?.departmentId ?? '');

  const save = useMutation({
    mutationFn: (body: object): Promise<{ temporaryPassword: string } | undefined> => employee
      ? api<undefined>(`/employees/${employee.id}`, body, 'PUT')
      : api<{ temporaryPassword: string }>('/employees', body),
  });
  const reset = useMutation({ mutationFn: () => api<{ temporaryPassword: string }>(`/employees/${employee!.id}/password`, {}) });
  const addDepartment = useMutation({
    mutationFn: () => api<Department>('/departments', { name: newDepartment }),
    onSuccess: async (d) => {
      await queryClient.invalidateQueries({ queryKey: ['departments'] });
      setDepartmentId(d.id);
      setNewDepartment('');
    },
  });

  const done = () => { void queryClient.invalidateQueries(); onClose(); };
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.currentTarget));
    const isActive = employee ? data.isActive === 'on' : true;
    const send = () => save.mutate({ ...data, isActive }, {
      onSuccess: (result) => {
        if (result) setSecret({ email: String(data.email), password: result.temporaryPassword });
        else done();
      },
    });
    if (employee?.isActive && !isActive) ask({ title: t('Désactiver ce compte ?'), detail: t('{name} ne pourra plus se connecter.', { name: `${employee.firstName} ${employee.lastName}` }), action: t('Désactiver'), run: send });
    else send();
  };

  if (secret) return <TemporaryPassword {...secret} onClose={done} />;
  if (!departments.data || !managers.data) return null;

  const field = (name: keyof Employee, label: string, type = 'text', required = true) => (
    <label className="block"><span className="label">{label}</span>
      <input className="input" name={name} type={type} required={required} defaultValue={String(employee?.[name] ?? (name === 'hireDate' ? today() : ''))} />
    </label>
  );

  return (
    <Panel size="large" title={employee ? t('Modifier la fiche') : t('Nouvel employé')} onClose={onClose}>
      {employee
        ? <div className="mb-5"><PhotoPicker id={employee.id} name={`${employee.firstName} ${employee.lastName}`} /></div>
        : <p className="mb-4 text-sm text-muted">{t('La photo s’ajoute après la création, avec le crayon de la fiche.')}</p>}
      <form className="space-y-4" onSubmit={submit}>
        <Alert>{save.error?.message ?? reset.error?.message ?? addDepartment.error?.message}</Alert>
        <div className="grid gap-3 sm:grid-cols-2">
          {field('firstName', t('Prénom'))}
          {field('lastName', t('Nom'))}
          {field('email', t('E-mail'), 'email')}
          {field('phone', t('Téléphone'), 'tel', false)}
          {field('jobTitle', t('Poste'))}
          {field('hireDate', t('Date d’embauche'), 'date')}
          <label className="block"><span className="label">{t('Service')}</span>
            <select className="input" name="departmentId" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
              <option value="">{t('Sans service')}</option>
              {departments.data.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </label>
          <div><span className="label">{t('Ajouter un service')}</span>
            <div className="flex gap-2">
              <input className="input" aria-label={t('Nom du nouveau service')} value={newDepartment} onChange={(e) => setNewDepartment(e.target.value)} />
              <button type="button" className="btn-ghost" disabled={newDepartment.trim().length < 2} onClick={() => addDepartment.mutate()}>{t('Ajouter')}</button>
            </div>
          </div>
          <label className="block"><span className="label">{t('Responsable')}</span>
            <select className="input" name="managerId" defaultValue={employee?.managerId ?? ''}>
              <option value="">{t('Aucun')}</option>
              {managers.data.filter((m) => m.id !== employee?.id).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </label>
          <label className="block"><span className="label">{t('Rôle')}</span>
            <select className="input" name="role" defaultValue={employee?.role ?? 'employe'}>
              {Object.entries(roles).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          {!employee && <ContractFields names={{ type: 'contract', endDate: 'contractEnd', trialEnd: 'trialEnd' }} />}
          <label className="block"><span className="label">{t('Jours de congé par an')}</span>
            <input className="input" name="annualLeaveDays" type="number" min={0} max={60} required defaultValue={employee?.annualLeaveDays ?? 24} />
          </label>
        </div>
        <label className="block"><span className="label">{t('Salaire mensuel brut (TND)')}</span>
          <input className="input" name="salary" type="number" min={0} step="0.001" inputMode="decimal" defaultValue={employee?.salary ?? ''} />
        </label>
        <h3 className="pt-2 text-lg font-extrabold">{t('Informations personnelles')}</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <ProfileFields employee={employee} />
          <label className="block"><span className="label">{t('N° CIN')}</span>
            <input className="input" name="nationalId" maxLength={300} defaultValue={employee?.nationalId ?? ''} />
          </label>
          <label className="block"><span className="label">{t('N° CNSS')}</span>
            <input className="input" name="socialSecurity" maxLength={300} defaultValue={employee?.socialSecurity ?? ''} />
          </label>
        </div>
        {employee && (
          <label className="flex items-center gap-3 rounded-2xl bg-soft p-3 font-semibold">
            <input type="checkbox" name="isActive" className="size-5 accent-brand" defaultChecked={employee.isActive} />{t('Compte actif')}
          </label>
        )}
        <button className="btn-primary w-full" disabled={save.isPending}>{employee ? t('Enregistrer') : t('Créer l’employé')}</button>
        {employee && employee.id !== user!.id && (
          <button type="button" className="btn-ghost w-full" disabled={reset.isPending}
            onClick={() => ask({
              title: t('Réinitialiser le mot de passe ?'), detail: t('La personne sera déconnectée et devra remplacer ce mot de passe à sa prochaine connexion.'), action: t('Réinitialiser'),
              run: () => reset.mutate(undefined, { onSuccess: (r) => setSecret({ email: employee.email, password: r.temporaryPassword }) }),
            })}>
            {t('Réinitialiser le mot de passe')}
          </button>
        )}
      </form>
      {employee && (
        <section className="mt-6 border-t border-line pt-4">
          <h3 className="mb-3 text-lg font-extrabold">{t('Contrats et départ')}</h3>
          <Contracts employeeId={employee.id} editable />
        </section>
      )}
      {employee && (
        <section className="mt-6 border-t border-line pt-4">
          <h3 className="mb-3 text-lg font-extrabold">{t('Documents joints')}</h3>
          <Documents employeeId={employee.id} />
        </section>
      )}
    </Panel>
  );
}
