import { useMutation } from '@tanstack/react-query';
import { useAuth } from '../auth';
import { Logo } from '../App';
import Icon, { type IconName } from '../components/Icon';
import Langue from '../components/Langue';
import { Alert } from '../components/ui';
import { t } from '../i18n';

const features: [IconName, string][] = [
  ['users', t('Les fiches de toute l’équipe, au même endroit')],
  ['leave', t('Des congés demandés et validés en deux clics')],
  ['clock', t('Présences et absences suivies chaque jour')],
];

export default function Connexion() {
  const { signIn } = useAuth();
  const login = useMutation({ mutationFn: signIn });
  return (
    <div className="grid min-h-screen lg:grid-cols-[1.1fr_1fr]">
      <section className="relative hidden overflow-hidden bg-forest p-12 text-white lg:flex lg:flex-col">
        <div className="absolute -top-24 -right-24 size-96 rounded-full bg-lime/20 blur-3xl" />
        <div className="absolute -bottom-32 -left-16 size-96 rounded-full bg-emerald-400/20 blur-3xl" />
        <Logo light />
        <div className="relative my-auto max-w-lg">
          <h2 className="text-5xl leading-[1.05] font-extrabold">{t('Votre équipe,')} <span className="text-lime">{t('claire')}</span> {t('au premier regard.')}</h2>
          <ul className="mt-10 space-y-3">
            {features.map(([icon, text]) => (
              <li key={icon} className="flex items-center gap-4 rounded-2xl bg-white/8 p-4 font-semibold">
                <span className="grid size-10 place-items-center rounded-xl bg-lime text-forest"><Icon name={icon} /></span>{text}
              </li>
            ))}
          </ul>
        </div>
      </section>
      <main className="flex items-center justify-center p-5">
        <form className="rise w-full max-w-sm space-y-4" onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          login.mutate({ email: String(data.get('email')), password: String(data.get('password')) });
        }}>
          <div className="flex items-center justify-between gap-3"><span className="lg:invisible"><Logo /></span><Langue className="btn-ghost" /></div>
          <div>
            <h1 className="text-3xl font-extrabold">{t('Connexion')}</h1>
            <p className="mt-1 text-muted">{t('Accédez à votre espace ressources humaines.')}</p>
          </div>
          <Alert>{login.error?.message}</Alert>
          <label className="block"><span className="label">{t('Adresse e-mail')}</span>
            <input className="input" type="email" name="email" autoComplete="username" required />
          </label>
          <label className="block"><span className="label">{t('Mot de passe')}</span>
            <input className="input" type="password" name="password" autoComplete="current-password" required />
          </label>
          <button className="btn-primary w-full" disabled={login.isPending}>
            {login.isPending ? t('Connexion…') : t('Se connecter')}
          </button>
          <p className="text-sm text-muted">{t('Mot de passe oublié ? Demandez au service RH de le réinitialiser.')}</p>
        </form>
      </main>
    </div>
  );
}
