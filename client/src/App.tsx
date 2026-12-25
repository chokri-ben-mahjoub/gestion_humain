import { useState, type ReactNode } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useLocation } from 'react-router';
import type { Page, Role, User } from './api';
import { useAuth, useOpenPage } from './auth';
import Icon, { type IconName } from './components/Icon';
import { Avatar, Panel } from './components/ui';
import Langue from './components/Langue';
import Notifications from './components/Notifications';
import { roles } from './format';
import Accueil from './pages/Accueil';
import Compte, { PasswordForm } from './pages/Compte';
import Conges from './pages/Conges';
import Connexion from './pages/Connexion';
import Demandes from './pages/Demandes';
import Employes from './pages/Employes';
import Evaluations from './pages/Evaluations';
import Paie from './pages/Paie';
import Planning from './pages/Planning';
import Presences from './pages/Presences';
import TableauDeBord from './pages/TableauDeBord';
import Utilisateurs from './pages/Utilisateurs';
import { applyTheme, toggleTheme } from './theme';
import { t } from './i18n';

const everyone: Role[] = ['admin_rh', 'manager', 'employe'];
const leads: Role[] = ['admin_rh', 'manager'];

/** Chaque page, avec les rôles qui y ont accès. L'API applique le même contrôle. */
const pages: { path: string; label: (role: Role) => string; icon: IconName; roles: Role[]; element: ReactNode }[] = [
  { path: '/', label: () => t('Accueil'), icon: 'home', roles: everyone, element: <Home /> },
  { path: '/employes', label: (r) => (r === 'manager' ? t('Mon équipe') : t('Employés')), icon: 'users', roles: leads, element: <Employes /> },
  { path: '/conges', label: () => t('Congés'), icon: 'leave', roles: everyone, element: <Conges /> },
  { path: '/planning', label: () => t('Planning'), icon: 'calendar', roles: leads, element: <Planning /> },
  { path: '/presences', label: () => t('Présences'), icon: 'clock', roles: everyone, element: <Presences /> },
  { path: '/paie', label: () => t('Paie'), icon: 'money', roles: everyone, element: <Paie /> },
  { path: '/demandes', label: () => t('Demandes'), icon: 'document', roles: everyone, element: <Demandes /> },
  { path: '/evaluations', label: () => t('Évaluations'), icon: 'star', roles: everyone, element: <Evaluations /> },
  { path: '/utilisateurs', label: () => t('Utilisateurs'), icon: 'lock', roles: ['admin_rh'], element: <Utilisateurs /> },
];

function Home() {
  return useAuth().user?.role === 'employe' ? <Accueil /> : <TableauDeBord />;
}

export function Logo({ light = false, compact = false }: { light?: boolean; compact?: boolean }) {
  return (
    <Link to="/" className={`flex items-center gap-2.5 font-display text-xl font-extrabold ${light ? 'text-white' : ''}`}>
      <img src="/icon.svg" alt="" className="size-9 rounded-xl ring-1 ring-white/15" /><span className={compact ? 'max-[26rem]:sr-only' : ''}>{t('Équipage')}</span>
    </Link>
  );
}

function ThemeButton({ className }: { className: string }) {
  const [dark, setDark] = useState(applyTheme);
  return (
    <button type="button" onClick={() => setDark(toggleTheme())} className={className}
      aria-label={dark ? t('Passer au thème clair') : t('Passer au thème sombre')}>
      <Icon name={dark ? 'sun' : 'moon'} />
    </button>
  );
}

/** Barre du bas, sur téléphone. Au-delà de sept pages, les dernières passent dans « Plus ». */
function BottomBar({ pages: all, role }: { pages: typeof pages; role: Role }) {
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  const shown = all.length > 7 ? all.slice(0, 6) : all;
  const rest = all.slice(shown.length);
  const item = (active: boolean) => `flex min-w-0 flex-1 cursor-pointer flex-col items-center gap-0.5 rounded-2xl py-1.5 text-[10px] font-bold ${active ? 'bg-forest text-lime' : 'text-muted'}`;
  return (
    <nav className="print:hidden! fixed inset-x-0 bottom-0 z-20 flex gap-0.5 border-t border-line bg-surface px-1 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] lg:hidden">
      {shown.map((p) => (
        <NavLink key={p.path} to={p.path} end={p.path === '/'} className={({ isActive }) => item(isActive)}>
          <Icon name={p.icon} /><span className="max-w-full truncate">{p.label(role)}</span>
        </NavLink>
      ))}
      {rest.length > 0 && (
        <button type="button" onClick={() => setOpen(true)} className={item(rest.some((p) => p.path === pathname))}>
          <Icon name="more" /><span className="max-w-full truncate">{t('Plus')}</span>
        </button>
      )}
      {open && (
        <Panel title={t('Autres pages')} onClose={() => setOpen(false)}>
          <ul className="space-y-2">
            {rest.map((p) => (
              <li key={p.path}>
                <Link to={p.path} onClick={() => setOpen(false)} className="flex items-center gap-3 rounded-2xl bg-soft p-4 font-bold">
                  <Icon name={p.icon} />{p.label(role)}
                </Link>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </nav>
  );
}

function Shell({ user }: { user: User }) {
  const { signOut } = useAuth();
  const open = useOpenPage();
  // Chaque navigation repart de l'onglet demandé, même depuis la page déjà ouverte.
  const { key } = useLocation();
  const allowed = pages.filter((p) => p.roles.includes(user.role) && open(p.path.slice(1) as Page));
  const name = `${user.firstName} ${user.lastName}`;
  return (
    <div className="min-h-screen lg:ps-68 print:ps-0!">
      <aside className="print:hidden! fixed inset-y-3 start-3 z-20 hidden w-62 flex-col rounded-[2rem] bg-forest p-4 text-white lg:flex">
        <div className="px-2 pt-1"><Logo light /></div>
        <nav className="mt-8 space-y-1.5">
          {allowed.map((p) => (
            <NavLink key={p.path} to={p.path} end={p.path === '/'}
              className={({ isActive }) => `flex items-center gap-3 rounded-2xl px-3.5 py-3 text-sm font-bold transition ${isActive ? 'bg-lime text-forest' : 'text-white/75 hover:bg-white/10 hover:text-white'}`}>
              <Icon name={p.icon} />{p.label(user.role)}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto rounded-2xl bg-white/8 p-3">
          <Link to="/compte" className="flex items-center gap-3">
            <Avatar name={name} id={user.id} className="size-10 !bg-lime !text-sm !text-forest" />
            <span className="min-w-0 text-sm">
              <span className="block truncate font-bold">{name}</span>
              <span className="block truncate text-white/65">{roles[user.role]}</span>
            </span>
          </Link>
          <div className="mt-3 flex flex-wrap gap-2">
            <Langue className="rounded-xl bg-white/10 px-2.5 hover:bg-white/20" />
            <Notifications className="grid size-10 cursor-pointer place-items-center rounded-xl bg-white/10 hover:bg-white/20" />
            <ThemeButton className="grid size-10 cursor-pointer place-items-center rounded-xl bg-white/10 hover:bg-white/20" />
            <button type="button" onClick={signOut} className="flex min-h-10 flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl bg-white/10 text-sm font-bold hover:bg-white/20">
              <Icon name="logout" className="size-4" />{t('Déconnexion')}
            </button>
          </div>
        </div>
      </aside>

      <header className="print:hidden! sticky top-0 z-20 flex items-center justify-between border-b border-line bg-canvas/90 px-4 py-3 backdrop-blur lg:hidden">
        <Logo compact />
        <div className="flex items-center gap-2">
          <Langue className="btn-ghost !min-h-10 !px-2.5" />
          <Notifications className="btn-ghost !min-h-10 !px-2.5" />
          <ThemeButton className="btn-ghost !min-h-10 !px-2.5" />
          <Link to="/compte" aria-label={t('Mon compte')}><Avatar name={name} id={user.id} /></Link>
        </div>
      </header>

      <main className="print:max-w-none! print:p-0! mx-auto max-w-6xl px-4 pt-5 pb-28 sm:px-6 lg:px-8 lg:pt-8 lg:pb-10">
        <Routes>
          {allowed.map((p) => <Route key={p.path} path={p.path} element={<div key={key} className="rise">{p.element}</div>} />)}
          <Route path="/compte" element={<div className="rise"><Compte /></div>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>

      <BottomBar pages={allowed} role={user.role} />
    </div>
  );
}

export default function App() {
  const { user, loading, signOut } = useAuth();
  if (loading) {
    return (
      <div className="grid min-h-screen place-items-center p-6 text-center text-muted">
        <p className="animate-pulse">{t('Chargement…')}<br /><span className="text-sm">{t('Le premier accès peut prendre une minute.')}</span></p>
      </div>
    );
  }
  if (!user) return <Connexion />;
  if (user.mustChangePassword) {
    return (
      <div className="grid min-h-screen place-items-center p-4">
        <div className="card w-full max-w-md">
          <Langue className="float-end text-brand-strong" />
          <h1 className="text-2xl font-extrabold">{t('Bienvenue, {name}', { name: user.firstName })}</h1>
          <p className="mt-1 mb-5 text-muted">{t('Remplacez le mot de passe provisoire par le vôtre.')}</p>
          <PasswordForm />
          <button type="button" onClick={signOut} className="btn-ghost mt-3 w-full">{t('Se déconnecter')}</button>
        </div>
      </div>
    );
  }
  return <Shell user={user} />;
}
