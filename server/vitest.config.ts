import { defineConfig } from 'vitest/config';

// Les fichiers partagent le même serveur PostgreSQL : exécution l'un après l'autre.
export default defineConfig({ test: { fileParallelism: false } });
