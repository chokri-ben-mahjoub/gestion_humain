import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Employee } from '../api';
import { useAuth } from '../auth';
import Contracts from '../components/Contracts';
import Documents from '../components/Documents';
import PhotoPicker from '../components/PhotoPicker';
import ProfileFields from '../components/ProfileFields';
import { Alert, Loaded, PageTitle } from '../components/ui';
import { contracts, fullDate, maritalStatuses, money, roles } from '../format';
import { t } from '../i18n';

export function PasswordForm() {
  const { changePassword } = useAuth();
  const change = useMutation({ mutationFn: changePassword });
  return (
    <form className="space-y-3" onSubmit={(e) => {
      e.preventDefault();
      const form = e.currentTarget;
      const data = new FormData(form);
      change.mutate(
        { currentPassword: String(data.get('current')), newPassword: String(data.get('next')) },
        { onSuccess: () => form.reset() },
      );
    }}>
      <Alert>{change.error?.message}</Alert>
      <Alert tone="good">{change.isSuccess && t('Mot de passe modifié.')}</Alert>
      <label className="block"><span className="label">{t('Mot de passe actuel')}</span>
        <input className="input" type="password" name="current" autoComplete="current-password" required />
      </label>
      <label className="block"><span className="label">{t('Nouveau mot de passe (10 caractères minimum)')}</span>
        <input className="input" type="password" name="next" autoComplete="new-password" minLength={10} required />
      </label>
      <button className="btn-primary w-full" disabled={change.isPending}>{t('Changer le mot de passe')}</button>
    </form>
  );
}

function ProfileForm({ employee }: { employee: Employee }) {
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: (body: object) => api('/employees/me/profile', body, 'PUT'),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['employee'] }),
  });
  return (
    <form className="card space-y-4" onSubmit={(e) => {
      e.preventDefault();
      save.mutate(Object.fromEntries(new FormData(e.currentTarget)));
    }}>
      <h2 className="text-lg font-extrabold">{t('Mes informations personnelles')}</h2>
      <Alert>{save.error?.message}</Alert>
      <Alert tone="good">{save.isSuccess && t('Profil enregistré.')}</Alert>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block"><span className="label">{t('Téléphone')}</span>
          <input className="input" name="phone" type="tel" maxLength={300} defaultValue={employee.phone ?? ''} />
        </label>
        <ProfileFields employee={employee} />
      </div>
      <button className="btn-primary w-full" disabled={save.isPending}>{t('Enregistrer mon profil')}</button>
    </form>
  );
}

export default function Compte() {
  const { user, signOut } = useAuth();
  const me = useQuery({ queryKey: ['employee', user!.id], queryFn: () => api<Employee>(`/employees/${user!.id}`) });
  return (
    <>
      <PageTitle title={t('Mon compte')} />
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Loaded query={me}>{(e) => (
          <section className="card">
            <h2 className="text-xl font-extrabold">{e.firstName} {e.lastName}</h2>
            <p className="mb-4 text-muted">{e.jobTitle}</p>
            <PhotoPicker id={e.id} name={`${e.firstName} ${e.lastName}`} />
            <dl className="mt-5 divide-y divide-line text-sm">
              {([[t('Matricule'), e.matricule], [t('E-mail'), e.email], [t('Téléphone'), e.phone], [t('Service'), e.department],
                [t('Responsable'), e.manager], [t('Rôle'), roles[e.role]], [t('Contrat'), contracts[e.contract]],
                [t('Date d’embauche'), fullDate(e.hireDate)], [t('Salaire mensuel brut'), e.salary != null && money(e.salary)], [t('N° CIN'), e.nationalId], [t('N° CNSS'), e.socialSecurity],
                [t('Situation familiale'), e.maritalStatus && maritalStatuses[e.maritalStatus]]] as const).map(([label, value]) => (
                <div key={label} className="flex justify-between gap-4 py-2.5">
                  <dt className="text-muted">{label}</dt><dd className="min-w-0 truncate font-semibold">{value || '—'}</dd>
                </div>
              ))}
            </dl>
          </section>
        )}</Loaded>
        <section className="space-y-4">
          <Loaded query={me}>{(e) => <ProfileForm employee={e} />}</Loaded>
          <div className="card"><h2 className="mb-4 text-lg font-extrabold">{t('Mes contrats')}</h2><Contracts employeeId={user!.id} /></div>
          <div className="card"><h2 className="mb-4 text-lg font-extrabold">{t('Mes documents')}</h2><Documents employeeId={user!.id} /></div>
          <div className="card"><h2 className="mb-4 text-lg font-extrabold">{t('Sécurité')}</h2><PasswordForm /></div>
          <button type="button" onClick={signOut} className="btn-danger w-full lg:hidden">{t('Se déconnecter')}</button>
        </section>
      </div>
    </>
  );
}
