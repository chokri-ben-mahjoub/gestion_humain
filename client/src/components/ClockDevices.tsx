import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { api, type ClockConnection, type ClockDevice, type ClockModel, type Timeclock } from '../api';
import { t } from '../i18n';
import { ask } from './Confirmation';
import Icon from './Icon';
import { Alert, Badge, Empty, Panel } from './ui';

const models: Record<ClockModel, string> = {
  zk_reseau: t('ZKTeco réseau : empreinte ou badge (K40, MB360, iClock…)'),
  zk_adms: t('ZKTeco avec menu « Cloud Server » ou « ADMS »'),
  zk_visage: t('ZKTeco visage (SpeedFace, ProFace…)'),
  zk_ancien: t('ZKTeco ancien modèle (UDP)'),
  zk_usb: t('ZKTeco sans réseau : clé USB'),
  zk_logiciel: t('Logiciel ZKTeco (ZKBioTime, ZKTime…)'),
  autre: t('Autre marque ou autre logiciel'),
};
const connections: Record<ClockConnection, [string, string]> = {
  push: [t('La pointeuse envoie ses pointages'), t('Rien à installer. La pointeuse doit avoir accès à Internet et le menu « Cloud Server » ou « ADMS ».')],
  agent: [t('Programme sur un ordinateur du bureau'), t('Un ordinateur du même réseau, allumé pendant le travail, lit la pointeuse et envoie les pointages.')],
  direct: [t('Lecture directe par le serveur'), t('Seulement si le serveur de l’application est sur le même réseau que la pointeuse, ou relié par VPN.')],
  api: [t('Envoi par un autre logiciel (API)'), t('Pour un informaticien : un logiciel envoie les pointages avec une clé.')],
  fichier: [t('Fichier Excel, CSV ou clé USB'), t('Vous importez le fichier de l’appareil quand vous le souhaitez.')],
};

function Form({ device, data, onClose }: { device: ClockDevice | null; data: Timeclock; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [model, setModel] = useState<ClockModel>(device?.model ?? 'zk_reseau');
  const [asked, setConnection] = useState<ClockConnection | null>(device?.connection ?? null);
  const allowed = data.models[model];
  const connection = asked && allowed.includes(asked) ? asked : allowed[0]!;
  const network = connection === 'agent' || connection === 'direct';
  const save = useMutation({
    mutationFn: (body: object) => (device ? api(`/timeclock/devices/${device.id}`, body, 'PUT') : api('/timeclock/devices', body)),
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: ['timeclock'] }); onClose(); },
  });
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const { isActive, ...body } = Object.fromEntries(new FormData(e.currentTarget));
    save.mutate({ ...body, isActive: isActive === 'on' });
  };
  return (
    <Panel size="moyen" title={device ? device.name : t('Ajouter un appareil')} onClose={onClose}>
      <form className="space-y-4" onSubmit={submit}>
        <label className="block"><span className="label">{t('Type d’appareil')}</span>
          <select className="input" name="model" value={model} onChange={(e) => setModel(e.target.value as ClockModel)}>
            {Object.entries(models).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <label className="block"><span className="label">{t('Mode de connexion')}</span>
          <select className="input" name="connection" value={connection} onChange={(e) => setConnection(e.target.value as ClockConnection)}>
            {allowed.map((key) => <option key={key} value={key}>{connections[key][0]}</option>)}
          </select>
          <span className="mt-1.5 block text-sm text-muted">{connections[connection][1]}</span>
        </label>
        {connection === 'direct' && data.hosted && (
          <Alert>{t('Votre application est hébergée sur Internet : elle ne peut pas joindre une pointeuse du réseau local. Préférez le programme sur un ordinateur.')}</Alert>
        )}
        <label className="block"><span className="label">{t('Nom de l’appareil')}</span>
          <input className="input" name="name" required minLength={2} maxLength={60} defaultValue={device?.name} placeholder={t('Entrée principale')} />
        </label>
        {network && (
          <div className="grid grid-cols-2 gap-3">
            <label className="col-span-2 block"><span className="label">{t('Adresse IP de la pointeuse')}</span>
              <input className="input" name="host" required dir="ltr" defaultValue={device?.host ?? ''} placeholder="192.168.1.201" />
            </label>
            <label className="block"><span className="label">{t('Port')}</span><input className="input" type="number" name="port" min={1} max={65535} required defaultValue={device?.port ?? 4370} /></label>
            <label className="block"><span className="label">{t('Protocole')}</span>
              <select key={model} className="input" name="protocol" defaultValue={device?.model === model ? device.protocol : model === 'zk_ancien' ? 'udp' : 'tcp'}>
                <option value="tcp">TCP</option><option value="udp">UDP</option>
              </select>
            </label>
            <label className="block"><span className="label">{t('Comm Key (facultatif)')}</span>
              <input className="input" name="commKey" inputMode="numeric" pattern="[0-9]*" autoComplete="off" placeholder={device?.hasCommKey ? t('Inchangé') : '0'} />
            </label>
            <label className="block"><span className="label">{t('Lire toutes les (minutes)')}</span><input className="input" type="number" name="syncMinutes" min={1} max={1440} required defaultValue={device?.syncMinutes ?? 10} /></label>
          </div>
        )}
        {connection === 'push' && (
          <>
            <label className="block"><span className="label">{t('Numéro de série')}</span>
              <input className="input" name="serial" required dir="ltr" maxLength={60} defaultValue={device?.serial ?? ''} />
              <span className="mt-1.5 block text-sm text-muted">{t('Sur l’étiquette de l’appareil, ou dans son menu d’informations.')}</span>
            </label>
            <label className="block"><span className="label">{t('N’accepter que cette adresse Internet (facultatif)')}</span>
              <input className="input" name="allowedIp" dir="ltr" defaultValue={device?.allowedIp ?? ''} placeholder={device?.lastIp ?? ''} />
              <span className="mt-1.5 block text-sm text-muted">
                {device?.lastIp ? t('Dernière adresse vue : {ip}.', { ip: device.lastIp }) : null} {t('Utile si votre bureau a une adresse fixe : la pointeuse n’envoie aucun mot de passe.')}
              </span>
            </label>
          </>
        )}
        <label className="flex cursor-pointer items-center gap-3 font-semibold">
          <input type="checkbox" name="isActive" className="size-5 accent-brand" defaultChecked={device?.isActive ?? true} />{t('Appareil actif')}
        </label>
        <Alert>{save.error?.message}</Alert>
        <button className="btn-primary w-full" disabled={save.isPending}>{t('Enregistrer')}</button>
      </form>
    </Panel>
  );
}

function ago(seconds: number): string {
  if (seconds < 120) return t('à l’instant');
  if (seconds < 7200) return t('il y a {n} min', { n: Math.floor(seconds / 60) });
  if (seconds < 172_800) return t('il y a {n} h', { n: Math.floor(seconds / 3600) });
  return t('il y a {n} jours', { n: Math.floor(seconds / 86_400) });
}

const Steps = ({ children }: { children: ReactNode }) => <ol className="list-decimal space-y-1.5 ps-5 text-sm">{children}</ol>;

/** Nom de fichier sans espace ni accent, à taper tel quel dans une commande. */
const programName = (name: string) => `pointeuse-${name.normalize('NFD').replace(/\p{M}/gu, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'zkteco'}.mjs`;

function Device({ device: d, data, onEdit, openImport }: { device: ClockDevice; data: Timeclock; onEdit: () => void; openImport: () => void }) {
  const queryClient = useQueryClient();
  const [key, setKey] = useState('');
  const path = `/timeclock/devices/${d.id}`;
  const refresh = () => { void queryClient.invalidateQueries(); };
  const test = useMutation({ mutationFn: () => api<{ serial: string | null; time: string | null; drift: number | null }>(`${path}/test`, undefined, 'POST') });
  const sync = useMutation({ mutationFn: () => api<{ added: number; unknown: number; total: number }>(`${path}/sync`, undefined, 'POST'), onSettled: refresh });
  const remove = useMutation({ mutationFn: () => api(path, undefined, 'DELETE'), onSuccess: refresh });
  const newKey = useMutation({ mutationFn: () => api<{ key: string }>(`${path}/key`, undefined, 'POST'), onSuccess: (r) => { setKey(r.key); refresh(); } });
  const program = useMutation({
    mutationFn: () => api<{ program: string }>(`${path}/program`, { url: location.origin }),
    onSuccess: (r) => {
      const url = URL.createObjectURL(new Blob([r.program], { type: 'text/javascript' }));
      Object.assign(document.createElement('a'), { href: url, download: programName(d.name) }).click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      refresh();
    },
  });
  const busy = test.isPending || sync.isPending || remove.isPending || newKey.isPending || program.isPending;
  const error = test.error ?? sync.error ?? remove.error ?? newKey.error ?? program.error;
  // Sans nouvelles depuis trois lectures manquées, ou une heure.
  const silent = d.seenSecondsAgo !== null && d.seenSecondsAgo > Math.max(3600, d.syncMinutes * 180);
  const replace = (action: () => void) => {
    if (!d.hasKey) action();
    else ask({ title: t('Remplacer la clé ?'), detail: t('La clé actuelle cessera de fonctionner.'), action: t('Remplacer'), run: action });
  };
  return (
    <li className="card space-y-3">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-56">
          <h2 className="text-lg font-extrabold break-words">{d.name}</h2>
          <p className="text-sm text-muted">{models[d.model]} · {connections[d.connection][0]}</p>
        </div>
        {!d.isActive ? <Badge>{t('Désactivé')}</Badge> : d.connection === 'fichier' ? null
          : d.lastError ? <Badge tone="bad">{t('En erreur')}</Badge>
            : d.seenSecondsAgo === null ? <Badge>{t('Jamais connectée')}</Badge>
              : <Badge tone={silent ? 'warn' : 'good'}>{t('Vue {when}', { when: ago(d.seenSecondsAgo) })}</Badge>}
        <button type="button" className="btn-ghost !min-h-10 !px-2.5" aria-label={t('Modifier {name}', { name: d.name })} onClick={onEdit}><Icon name="edit" className="size-4" /></button>
        <button type="button" className="btn-ghost !min-h-10 !px-2.5" disabled={busy} aria-label={t('Retirer {name}', { name: d.name })}
          onClick={() => ask({ title: t('Retirer {name} ?', { name: d.name }), detail: t('Les pointages déjà reçus sont gardés.'), action: t('Retirer'), run: () => remove.mutate() })}><Icon name="close" className="size-4" /></button>
      </div>
      {d.lastPunchAt && <p className="text-sm">{t('Dernier pointage reçu :')} <bdi>{d.lastPunchAt}</bdi></p>}
      <Alert>{error?.message ?? (d.isActive && !test.isSuccess && !sync.isSuccess && d.lastError ? t(d.lastError) : null)}</Alert>

      {d.connection === 'direct' && (
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-ghost" disabled={busy} onClick={() => { sync.reset(); test.mutate(); }}>{test.isPending ? t('Test en cours…') : t('Tester la connexion')}</button>
          <button type="button" className="btn-primary" disabled={busy} onClick={() => { test.reset(); sync.mutate(); }}>{sync.isPending ? t('Lecture en cours…') : t('Lire maintenant')}</button>
        </div>
      )}
      {test.isSuccess && (
        <Alert tone={test.data.drift !== null && Math.abs(test.data.drift) > 2 ? 'bad' : 'good'}>
          {t('Connexion réussie.')} {test.data.serial && t('Numéro de série : {serial}.', { serial: test.data.serial })}{' '}
          {test.data.drift !== null && Math.abs(test.data.drift) > 2 && t('L’heure de la pointeuse est décalée de {n} minutes : réglez-la, sinon les retards seront faux.', { n: Math.abs(test.data.drift) })}
        </Alert>
      )}
      <Alert tone="good">{sync.isSuccess && t('{total} pointages dans l’appareil, {added} nouveaux, dont {unknown} sans employé associé.', sync.data)}</Alert>

      {d.connection === 'push' && (
        <Steps>
          <li>{t('Sur la pointeuse, ouvrez le menu de communication, puis « Cloud Server » ou « ADMS ».')}</li>
          <li>{data.pushHost
            ? <>{t('Activez le nom de domaine et HTTPS, puis saisissez :')} <bdi className="font-bold break-all">{data.pushHost}</bdi>, {t('port 443.')}</>
            : t('Saisissez l’adresse et le port du serveur de l’application.')}</li>
          <li>{t('Redémarrez la pointeuse. Elle apparaît ici comme « vue » en quelques minutes.')}</li>
          {data.pushHost && <li>{t('Si elle ne propose pas HTTPS, choisissez plutôt le programme sur un ordinateur.')}</li>}
        </Steps>
      )}
      {d.connection === 'agent' && (
        <>
          <Steps>
            <li>{t('Sur un ordinateur du même réseau que la pointeuse, installez Node.js (nodejs.org), version 22 ou plus.')}</li>
            <li>{t('Téléchargez le programme sur cet ordinateur. Il contient une clé : ne le partagez pas.')}</li>
            <li>{t('Dans le dossier du fichier, lancez :')} <code dir="ltr" className="rounded-lg bg-soft px-1.5 py-0.5 break-all">node {programName(d.name)}</code></li>
            <li>{t('Laissez la fenêtre ouverte. Pour un démarrage automatique, ajoutez cette commande au Planificateur de tâches de Windows.')}</li>
          </Steps>
          <button type="button" className="btn-primary" disabled={busy} onClick={() => replace(() => program.mutate())}>
            <Icon name="download" className="size-4" />{d.hasKey ? t('Télécharger de nouveau le programme') : t('Télécharger le programme')}
          </button>
        </>
      )}
      {d.connection === 'api' && (
        <>
          <p className="text-sm">{t('Le logiciel envoie les pointages à cette adresse, avec la clé dans l’en-tête Authorization :')}</p>
          <pre dir="ltr" className="overflow-x-auto rounded-2xl bg-soft p-3 text-xs">{`POST ${location.origin}/api/clock\nAuthorization: Bearer ${key || '…'}\nContent-Type: application/json\n\n{"punches": [{"pin": "12", "at": "2026-01-05 08:57:00"}]}`}</pre>
          {key && <Alert tone="good">{t('Copiez la clé maintenant : elle ne sera plus affichée.')}</Alert>}
          <button type="button" className="btn-primary" disabled={busy} onClick={() => replace(() => newKey.mutate())}>{d.hasKey ? t('Remplacer la clé') : t('Créer une clé')}</button>
        </>
      )}
      {d.connection === 'fichier' && (
        <>
          <p className="text-sm">{t('Sur la pointeuse, copiez les pointages sur une clé USB (fichier attlog.dat), ou exportez-les depuis son logiciel en Excel ou CSV.')}</p>
          <button type="button" className="btn-primary" onClick={openImport}>{t('Importer un fichier')}</button>
        </>
      )}
    </li>
  );
}

export default function ClockDevices({ data, openImport }: { data: Timeclock; openImport: () => void }) {
  const [edited, setEdited] = useState<ClockDevice | 'nouveau' | null>(null);
  return (
    <div className="space-y-4">
      <button type="button" className="btn-primary" onClick={() => setEdited('nouveau')}><Icon name="plus" className="size-4" />{t('Ajouter un appareil')}</button>
      {data.devices.length === 0 ? <Empty>{t('Aucun appareil. Ajoutez votre pointeuse pour recevoir ses pointages.')}</Empty> : (
        <ul className="space-y-3">
          {data.devices.map((d) => <Device key={`${d.id}${d.connection}`} device={d} data={data} onEdit={() => setEdited(d)} openImport={openImport} />)}
        </ul>
      )}
      {edited && <Form device={edited === 'nouveau' ? null : edited} data={data} onClose={() => setEdited(null)} />}
    </div>
  );
}
