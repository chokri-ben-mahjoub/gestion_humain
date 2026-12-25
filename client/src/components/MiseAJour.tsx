import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { t } from '../i18n';

async function onlineVersion(): Promise<string> {
  const response = await fetch('/version.json', { cache: 'no-store' });
  if (!response.ok) throw new Error('Version indisponible');
  return ((await response.json()) as { version: string }).version;
}

/** Propose de recharger l'application quand une nouvelle version est en ligne. */
export default function MiseAJour() {
  const [postponed, setPostponed] = useState('');
  // Contrôle toutes les cinq minutes et au retour sur l'onglet.
  const { data: online } = useQuery({
    queryKey: ['version'], queryFn: onlineVersion, enabled: import.meta.env.PROD, refetchInterval: 300_000,
  });
  if (!online || online === __APP_VERSION__ || online === postponed) return null;
  return (
    <div role="status" className="card rise print:hidden! fixed inset-x-4 bottom-24 z-30 sm:start-auto sm:w-96 lg:bottom-6">
      <p className="font-bold">{t('Une nouvelle version est disponible')}</p>
      <p className="mt-1 text-sm text-muted">{t('Enregistrez votre saisie en cours avant de mettre à jour.')}</p>
      <div className="mt-4 flex gap-2">
        <button type="button" onClick={() => location.reload()} className="btn-primary flex-1">{t('Mettre à jour')}</button>
        <button type="button" onClick={() => setPostponed(online)} className="btn-ghost">{t('Plus tard')}</button>
      </div>
    </div>
  );
}
