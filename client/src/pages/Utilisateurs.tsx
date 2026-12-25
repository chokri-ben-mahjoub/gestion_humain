import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api, type Account, type ClosedPages, type Page } from '../api';
import { useAuth } from '../auth';
import EmployeeForm, { TemporaryPassword } from '../components/EmployeeForm';
import History from '../components/History';
import { ask } from '../components/Confirmation';
import Icon from '../components/Icon';
import { Alert, Avatar, Badge, Empty, Loaded, Panel, PageTitle, Segmented, useStartView } from '../components/ui';
import { pageNames, roles } from '../format';
import { t } from '../i18n';

function UserForm({ user, onClose }: { user: Account; onClose: () => void }) {
  const self = useAuth().user!.id === user.id;
  const queryClient = useQueryClient();
  const [role, setRole] = useState(user.role);
  const save = useMutation({
    mutationFn: (body: object) => api(`/users/${user.id}`, body, 'PUT'),
    onSuccess: () => { void queryClient.invalidateQueries(); onClose(); },
  });
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const isActive = self || data.get('isActive') === 'on';
    const send = () => save.mutate({
      firstName: data.get('firstName'), lastName: data.get('lastName'), email: data.get('email'),
      role, isActive,
    });
    if (user.isActive && !isActive) ask({ title: t('Désactiver ce compte ?'), detail: t('{name} ne pourra plus se connecter.', { name: `${user.firstName} ${user.lastName}` }), action: t('Désactiver'), run: send });
    else send();
  };
  return (
    <Panel title={t('Modifier l’utilisateur')} onClose={onClose}>
      <form className="space-y-4" onSubmit={submit}>
        <Alert>{save.error?.message}</Alert>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block"><span className="label">{t('Prénom')}</span>
            <input className="input" name="firstName" required minLength={2} maxLength={60} defaultValue={user.firstName} />
          </label>
          <label className="block"><span className="label">{t('Nom')}</span>
            <input className="input" name="lastName" required minLength={2} maxLength={60} defaultValue={user.lastName} />
          </label>
        </div>
        <label className="block"><span className="label">{t('E-mail')}</span>
          <input className="input" name="email" type="email" required maxLength={200} defaultValue={user.email} />
        </label>
        <label className="block"><span className="label">{t('Rôle')}</span>
          <select className="input" value={role} disabled={self} onChange={(e) => setRole(e.target.value as Account['role'])}>
            {Object.entries(roles).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        {role === 'employe' && user.reports > 0 && (
          <p className="rounded-2xl bg-amber-500/20 px-4 py-3 text-sm font-semibold text-amber-900 dark:text-amber-200">
            {t('Cette personne est responsable de {n} employé(s) : ils n’auront plus de responsable.', { n: user.reports })}
          </p>
        )}
        <label className="flex items-center gap-3 rounded-2xl bg-soft p-3 font-semibold">
          <input type="checkbox" name="isActive" className="size-5 accent-brand" disabled={self} defaultChecked={user.isActive} />{t('Compte actif')}
        </label>
        {self && <p className="text-sm text-muted">{t('Vous ne pouvez pas changer votre propre rôle ni désactiver votre compte.')}</p>}
        <button className="btn-primary w-full" disabled={save.isPending}>{t('Enregistrer')}</button>
      </form>
    </Panel>
  );
}

function PasswordReset({ user, onClose }: { user: Account; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [password, setPassword] = useState('');
  const reset = useMutation({
    mutationFn: (body: { password?: string }) => api<{ temporaryPassword: string }>(`/employees/${user.id}/password`, body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['users'] }),
  });
  if (reset.data) return <TemporaryPassword email={user.email} password={reset.data.temporaryPassword} onClose={onClose} />;
  return (
    <Panel title={t('Mot de passe de {name}', { name: `${user.firstName} ${user.lastName}` })} onClose={onClose}>
      <p className="mb-4 text-muted">{t('La personne sera déconnectée et devra remplacer ce mot de passe à sa prochaine connexion.')}</p>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); reset.mutate({ password }); }}>
        <Alert>{reset.error?.message}</Alert>
        <label className="block"><span className="label">{t('Nouveau mot de passe (10 caractères minimum)')}</span>
          <input className="input" dir="ltr" autoComplete="off" autoCapitalize="none" spellCheck={false} minLength={10} maxLength={72} required
            value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        <div className="grid gap-2 sm:grid-cols-2">
          <button type="button" className="btn-ghost" disabled={reset.isPending} onClick={() => reset.mutate({})}>{t('Générer un mot de passe')}</button>
          <button className="btn-primary" disabled={reset.isPending}>{t('Utiliser ce mot de passe')}</button>
        </div>
      </form>
    </Panel>
  );
}

function Users() {
  const me = useAuth().user!.id;
  const [search, setSearch] = useState('');
  const [role, setRole] = useState('');
  const [status, setStatus] = useState<'actifs' | 'sortis'>('actifs');
  const [action, setAction] = useState<{ kind: 'edit' | 'password'; user: Account } | null>(null);
  const query = useQuery({ queryKey: ['users'], queryFn: () => api<Account[]>('/users') });
  const term = search.trim().toLowerCase();
  const close = () => setAction(null);
  return (
    <>
      <div className="mb-4 flex flex-col gap-2 sm:flex-row">
        <label className="relative flex-1">
          <span className="sr-only">{t('Rechercher')}</span>
          <Icon name="search" className="absolute top-3 start-3.5 size-5 text-muted" />
          <input className="input !ps-11" type="search" placeholder={t('Nom, e-mail ou matricule')} value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        <select className="input sm:!w-52" aria-label={t('Rôle')} value={role} onChange={(e) => setRole(e.target.value)}>
          <option value="">{t('Tous les rôles')}</option>
          {Object.entries(roles).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
        <Segmented value={status} onChange={setStatus} options={[['actifs', t('Actifs')], ['sortis', t('Désactivés')]]} />
      </div>
      <Loaded query={query}>{(all) => {
        const list = all.filter((u) => u.isActive === (status === 'actifs') && (!role || u.role === role)
          && `${u.firstName} ${u.lastName} ${u.firstName} ${u.email} ${u.matricule}`.toLowerCase().includes(term));
        return list.length === 0 ? <Empty>{t('Aucun utilisateur ne correspond.')}</Empty> : (
          <ul className="space-y-2">
            {list.map((u) => {
              const name = `${u.firstName} ${u.lastName}`;
              return (
                <li key={u.id} className="card flex flex-wrap items-center gap-3 !p-3 sm:!p-4">
                  <Avatar name={name} id={u.id} />
                  <div className="min-w-0 flex-1 basis-48">
                    <p className="truncate font-extrabold">{name}</p>
                    <p className="truncate text-sm text-muted"><bdi>{u.email}</bdi> · <bdi>{u.matricule}</bdi></p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {u.mustChangePassword && <Badge tone="warn">{t('Mot de passe provisoire')}</Badge>}
                    <Badge tone={u.role === 'employe' ? 'neutral' : 'info'}>{roles[u.role]}</Badge>
                  </div>
                  <div className="flex gap-2">
                    {u.id === me
                      ? <Link to="/compte" className="btn-ghost !min-h-10 !px-2.5" aria-label={t('Changer mon mot de passe')} title={t('Changer mon mot de passe')}><Icon name="lock" className="size-4" /></Link>
                      : <button type="button" className="btn-ghost !min-h-10 !px-2.5" aria-label={t('Mot de passe de {name}', { name })} title={t('Mot de passe')} onClick={() => setAction({ kind: 'password', user: u })}><Icon name="lock" className="size-4" /></button>}
                    <button type="button" className="btn-ghost !min-h-10 !px-2.5" aria-label={t('Modifier {name}', { name })} title={t('Modifier')} onClick={() => setAction({ kind: 'edit', user: u })}><Icon name="edit" className="size-4" /></button>
                  </div>
                </li>
              );
            })}
          </ul>
        );
      }}</Loaded>
      {action?.kind === 'edit' && <UserForm user={action.user} onClose={close} />}
      {action?.kind === 'password' && <PasswordReset user={action.user} onClose={close} />}
    </>
  );
}

/** Les employés n'ont ni la page Employés ni le planning, qui montrent les autres personnes. */
const leadOnly: Page[] = ['employes', 'planning'];

function AccessForm({ saved }: { saved: ClosedPages }) {
  const queryClient = useQueryClient();
  const [closed, setClosed] = useState(saved);
  const save = useMutation({
    mutationFn: () => api('/users/access', closed, 'PUT'),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['access'] }),
  });
  const toggle = (role: keyof ClosedPages, page: Page) => {
    save.reset();
    setClosed({ ...closed, [role]: closed[role].includes(page) ? closed[role].filter((p) => p !== page) : [...closed[role], page] });
  };
  return (
    <form className="card space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <p className="text-muted">{t('Cochez les pages ouvertes à chaque rôle. L’accueil et « Mon compte » restent toujours ouverts.')}</p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-muted">
              <th scope="col" className="py-3 text-start">{t('Page')}</th>
              {Object.values(roles).map((label) => <th key={label} scope="col" className="px-2 py-3 text-center">{label}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {(Object.entries(pageNames) as [Page, string][]).map(([page, label]) => (
              <tr key={page}>
                <th scope="row" className="py-2 text-start font-bold">{label}</th>
                <td className="px-2 text-center"><input type="checkbox" className="size-5 accent-brand" checked disabled aria-label={`${label} · ${roles.admin_rh}`} /></td>
                {(['manager', 'employe'] as const).map((role) => (
                  <td key={role} className="px-2 text-center">
                    {role === 'employe' && leadOnly.includes(page) ? <span className="text-muted">—</span> : (
                      <label className="inline-grid size-10 cursor-pointer place-items-center">
                        <input type="checkbox" className="size-5 cursor-pointer accent-brand" aria-label={`${label} · ${roles[role]}`}
                          checked={!closed[role].includes(page)} onChange={() => toggle(role, page)} />
                      </label>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-sm text-muted">{t('Si Congés est fermé aux managers, les demandes sont envoyées aux RH. Si Présences est fermé, le rôle ne peut plus pointer.')}</p>
      <Alert>{save.error?.message}</Alert>
      <Alert tone="good">{save.isSuccess && t('Accès enregistrés. Le menu de chacun se met à jour à la prochaine ouverture de l’application.')}</Alert>
      <button className="btn-primary w-full" disabled={save.isPending}>{t('Enregistrer les accès')}</button>
    </form>
  );
}

function Access() {
  // Toujours relu à l'ouverture : le formulaire part de ce qui est enregistré.
  const query = useQuery({ queryKey: ['access'], queryFn: () => api<ClosedPages>('/users/access'), gcTime: 0 });
  return <Loaded query={query}>{(saved) => <AccessForm saved={saved} />}</Loaded>;
}

/** Efface toutes les données de l'application ; seul le compte de l'administrateur connecté reste. */
function ResetData() {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const reset = useMutation({
    mutationFn: () => api('/users/reset', { password, confirmation }),
    onSuccess: () => { void queryClient.invalidateQueries(); setOpen(false); setPassword(''); setConfirmation(''); },
  });
  const close = () => { setOpen(false); reset.reset(); setPassword(''); setConfirmation(''); };
  return (
    <div className="card space-y-4">
      <p className="font-extrabold">{t('Vider toutes les données')}</p>
      <p className="text-muted">{t('Supprime les employés, départements, congés, présences, pointages, heures supplémentaires, paie, contrats, prêts, demandes, notes de frais, évaluations, documents, notifications et l’historique. Seul votre compte est gardé, avec les réglages de la paie, de la pointeuse, les horaires, les jours fériés et les accès par rôle.')}</p>
      <Alert tone="good">{reset.isSuccess && t('Toutes les données ont été supprimées.')}</Alert>
      <button type="button" className="btn-danger w-full" onClick={() => { reset.reset(); setOpen(true); }}>
        <Icon name="alert" className="size-4" />{t('Vider toutes les données')}
      </button>
      {open && (
        <Panel title={t('Vider toutes les données')} onClose={close}>
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); reset.mutate(); }}>
            <p className="rounded-2xl bg-red-500/15 px-4 py-3 font-semibold text-red-800 dark:text-red-200">
              {t('Cette action est définitive : les données supprimées ne peuvent pas être récupérées.')}
            </p>
            <Alert>{reset.error?.message}</Alert>
            <label className="block"><span className="label">{t('Votre mot de passe')}</span>
              <input className="input" type="password" dir="ltr" autoComplete="current-password" required maxLength={200}
                value={password} onChange={(e) => setPassword(e.target.value)} />
            </label>
            <label className="block"><span className="label">{t('Tapez VIDER pour confirmer.')}</span>
              <input className="input" dir="ltr" autoComplete="off" autoCapitalize="characters" spellCheck={false} required
                value={confirmation} onChange={(e) => setConfirmation(e.target.value)} />
            </label>
            <button className="btn-danger w-full" disabled={reset.isPending || confirmation !== 'VIDER'}>{t('Supprimer définitivement')}</button>
          </form>
        </Panel>
      )}
    </div>
  );
}

/** Ajoute des personnes fictives pour une démonstration, une fois les données vidées. */
function DemoData() {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const demo = useMutation({
    mutationFn: () => api<{ people: number }>('/users/demo', { password }),
    onSuccess: () => { void queryClient.invalidateQueries(); setOpen(false); setPassword(''); },
  });
  const close = () => { setOpen(false); demo.reset(); setPassword(''); };
  return (
    <div className="card space-y-4">
      <p className="font-extrabold">{t('Données de démonstration')}</p>
      <p className="text-muted">{t('Ajoute neuf personnes fictives avec leurs services, contrats, salaires, congés et trois semaines de présences. Possible seulement quand les données ont été vidées.')}</p>
      <p className="text-sm text-muted">{t('Les comptes (karim.trabelsi@demo.test, sami.gharbi@demo.test…) utilisent votre mot de passe.')}</p>
      <Alert tone="good">{demo.data && t('{n} personnes de démonstration ajoutées.', { n: demo.data.people })}</Alert>
      <button type="button" className="btn-primary w-full" onClick={() => { demo.reset(); setOpen(true); }}>
        <Icon name="users" className="size-4" />{t('Charger les données de démonstration')}
      </button>
      {open && (
        <Panel title={t('Charger les données de démonstration')} onClose={close}>
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); demo.mutate(); }}>
            <Alert>{demo.error?.message}</Alert>
            <label className="block"><span className="label">{t('Votre mot de passe')}</span>
              <input className="input" type="password" dir="ltr" autoComplete="current-password" required maxLength={200}
                value={password} onChange={(e) => setPassword(e.target.value)} />
            </label>
            <button className="btn-primary w-full" disabled={demo.isPending}>{t('Charger les données de démonstration')}</button>
          </form>
        </Panel>
      )}
    </div>
  );
}

export default function Utilisateurs() {
  const [view, setView] = useState(useStartView(['comptes', 'acces', 'historique', 'donnees']));
  const [creating, setCreating] = useState(false);
  return (
    <>
      <PageTitle title={t('Utilisateurs')} subtitle={t('Comptes, rôles et mots de passe')}>
        <Segmented value={view} onChange={setView} options={[['comptes', t('Comptes')], ['acces', t('Accès par rôle')], ['historique', t('Historique')], ['donnees', t('Données')]]} />
        {view === 'comptes' && <button type="button" className="btn-primary" onClick={() => setCreating(true)}><Icon name="plus" className="size-4" />{t('Ajouter un utilisateur')}</button>}
      </PageTitle>
      {view === 'comptes' ? <Users /> : view === 'acces' ? <Access /> : view === 'donnees' ? <div className="space-y-4"><DemoData /><ResetData /></div> : <History />}
      {creating && <EmployeeForm employee={null} onClose={() => setCreating(false)} />}
    </>
  );
}
