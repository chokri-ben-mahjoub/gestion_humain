import { createApp } from './app.js';
import { config } from './config.js';
import { migrate } from './db/migrate.js';
import { createPool } from './db/pool.js';
import { startTimeclock } from './timeclock/sync.js';

await migrate();
const pool = createPool();
const server = createApp(pool).listen(config.port, config.host, () => {
  console.log(`API prête sur http://${config.host}:${config.port}`);
});

const stopTimeclock = startTimeclock(pool);

// Arrêt propre : les requêtes en cours se terminent avant la fermeture de la base.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    stopTimeclock();
    server.close(() => { void pool.end().then(() => process.exit(0)); });
  });
}
