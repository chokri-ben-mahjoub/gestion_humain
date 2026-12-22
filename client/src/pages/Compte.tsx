import { useMutation, useQuery } from '@tanstack/react-query';
import { api, type Employee } from '../api';
import { useAuth } from '../auth';
import { Alert, Avatar, Loaded, PageTitle } from '../components/ui';
import { contracts, fullDate, roles } from '../format';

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
      <Alert tone="good">{change.isSuccess && 'Mot de passe modifié.'}</Alert>
      <label className="block"><span className="label">Mot de passe actuel</span>
        <input className="input" type="password" name="current" autoComplete="current-password" required />
      </label>
      <label className="block"><span className="label">Nouveau mot de passe (10 caractères minimum)</span>
        <input className="input" type="password" name="next" autoComplete="new-password" minLength={10} required />
      </label>
      <button className="btn-primary w-full" disabled={change.isPending}>Changer le mot de passe</button>
    </form>
  );
}

export default function Compte() {
  const { user, signOut } = useAuth();
  const me = useQuery({ queryKey: ['employee', user!.id], queryFn: () => api<Employee>(`/employees/${user!.id}`) });
  return (
    <>
      <PageTitle title="Mon compte" />
      <div className="grid gap-4 lg:grid-cols-2">
        <Loaded query={me}>{(e) => (
          <section className="card">
            <div className="flex items-center gap-4">
              <Avatar name={`${e.firstName} ${e.lastName}`} className="size-16 text-xl" />
              <div>
                <h2 className="text-xl font-extrabold">{e.firstName} {e.lastName}</h2>
                <p className="text-muted">{e.jobTitle}</p>
              </div>
            </div>
            <dl className="mt-5 divide-y divide-line text-sm">
              {([['Matricule', e.matricule], ['E-mail', e.email], ['Téléphone', e.phone], ['Service', e.department],
                ['Responsable', e.manager], ['Rôle', roles[e.role]], ['Contrat', contracts[e.contract]],
                ['Date d’embauche', fullDate(e.hireDate)]] as const).map(([label, value]) => (
                <div key={label} className="flex justify-between gap-4 py-2.5">
                  <dt className="text-muted">{label}</dt><dd className="min-w-0 truncate font-semibold">{value || '—'}</dd>
                </div>
              ))}
            </dl>
          </section>
        )}</Loaded>
        <section className="space-y-4">
          <div className="card"><h2 className="mb-4 text-lg font-extrabold">Sécurité</h2><PasswordForm /></div>
          <button type="button" onClick={signOut} className="btn-danger w-full lg:hidden">Se déconnecter</button>
        </section>
      </div>
    </>
  );
}
