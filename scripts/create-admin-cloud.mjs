// Crée l'administrateur RH sur la base hébergée (réglages lus dans .env.cloud).
// Usage : node scripts/create-admin-cloud.mjs
import { spawnSync } from 'node:child_process';
import { Writable } from 'node:stream';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

process.loadEnvFile(fileURLToPath(new URL('../.env.cloud', import.meta.url)));

// Sortie que l'on peut rendre muette pendant la saisie du mot de passe.
let muted = false;
const output = new Writable({
  write(chunk, _encoding, done) {
    if (!muted) process.stdout.write(chunk);
    done();
  },
});
const rl = createInterface({ input: process.stdin, output, terminal: true });
const firstName = await rl.question('Votre prénom : ');
const lastName = await rl.question('Votre nom : ');
const email = await rl.question('Adresse e-mail de l’administrateur : ');
process.stdout.write('Mot de passe (10 caractères minimum, rien ne s’affiche) : ');
muted = true;
const password = await rl.question('');
rl.close();
process.stdout.write('\n');

const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/db/create-admin.ts'], {
  cwd: fileURLToPath(new URL('../server/', import.meta.url)),
  env: {
    ...process.env, ADMIN_EMAIL: email.trim(), ADMIN_PASSWORD: password,
    ADMIN_FIRST_NAME: firstName.trim(), ADMIN_LAST_NAME: lastName.trim(),
  },
  stdio: 'inherit',
});
process.exit(result.status ?? 1);
