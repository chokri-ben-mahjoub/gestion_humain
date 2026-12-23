import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

// Vercel fournit le commit déployé ; ailleurs, l'heure de construction distingue les versions.
const version = process.env.VERCEL_GIT_COMMIT_SHA || String(Date.now());

/** Publie la version en ligne, que l'application ouverte compare à la sienne. */
const versionFile: Plugin = {
  name: 'version-file',
  generateBundle() {
    this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ version }) });
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss(), versionFile],
  define: { __APP_VERSION__: JSON.stringify(version) },
  server: { port: 5175, proxy: { '/api': 'http://127.0.0.1:3001' } },
});
