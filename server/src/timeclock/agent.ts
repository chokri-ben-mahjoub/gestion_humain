// Programme à lancer sur un ordinateur du même réseau que la pointeuse. Il la lit régulièrement et envoie
// les nouveaux pointages à l'application. Le serveur ne l'exécute pas : il le fournit au téléchargement (program.ts).
import { explain, readDevice, type DeviceAddress } from './zk.js';

const URL_BASE = '__ADRESSE__';
const KEY = '__CLE__';
const once = process.argv.includes('--une-fois');

async function call<T>(body?: object): Promise<T> {
  const res = await fetch(`${URL_BASE}/api/clock`, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${KEY}`, ...(body && { 'Content-Type': 'application/json' }) },
    ...(body && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(120_000),
  });
  const data = await res.json().catch(() => ({})) as T & { message?: string };
  if (!res.ok) throw new Error(data.message ?? `Réponse ${res.status} de l'application.`);
  return data;
}

const log = (message: string) => console.log(`${new Date().toLocaleString('fr-FR')}  ${message}`);

async function pass(): Promise<number> {
  const config = await call<{ device: DeviceAddress & { syncMinutes: number }; since: string }>();
  const { device } = config;
  let content;
  try {
    content = await readDevice(device);
  } catch (error) {
    const message = explain(error);
    log(message);
    await call({ error: message });
    return device.syncMinutes;
  }
  const fresh = content.punches.filter((p) => p.at >= config.since);
  let added = 0;
  // Au moins un envoi, même vide : l'application sait ainsi que la pointeuse répond.
  for (let i = 0; i === 0 || i < fresh.length; i += 500) {
    added += (await call<{ added: number }>({ serial: content.serial, punches: fresh.slice(i, i + 500) })).added;
  }
  for (let i = 0; i < content.users.length; i += 500) await call({ users: content.users.slice(i, i + 500) });
  log(`${content.punches.length} pointages dans l'appareil, ${added} nouveau(x) envoyé(s).`);
  return device.syncMinutes;
}

log(`Lecture de la pointeuse pour ${URL_BASE}`);
for (;;) {
  let minutes = 5;
  try {
    minutes = await pass();
  } catch (error) {
    log(`Envoi impossible : ${(error as Error).message}`);
    if (once) process.exitCode = 1;
  }
  if (once) break;
  await new Promise((resolve) => setTimeout(resolve, minutes * 60_000));
}
