import { readFile } from 'node:fs/promises';
import * as nodeModule from 'node:module';

/** Réunit la lecture de l'appareil et l'envoi en un seul fichier, prêt à lancer avec Node.js. */
export async function agentProgram(url: string, key: string): Promise<string> {
  // En développement les sources sont en TypeScript ; une fois construites, en JavaScript.
  const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
  const [zk, agent] = await Promise.all(['zk', 'agent'].map(async (name) => {
    const source = await readFile(new URL(`./${name}.${extension}`, import.meta.url), 'utf8');
    return extension === 'ts' ? nodeModule.stripTypeScriptTypes(source) : source;
  }));
  return `${zk}\n${agent}`
    .replace(/^import .* from '\.\/zk\.js';\s*$/m, '')
    // Fonction de remplacement : un « $ » dans la valeur resterait sinon interprété.
    .replace("'__ADRESSE__'", () => JSON.stringify(url))
    .replace("'__CLE__'", () => JSON.stringify(key));
}
