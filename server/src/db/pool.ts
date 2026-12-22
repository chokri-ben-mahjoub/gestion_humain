import pg from 'pg';
import { config } from '../config.js';

// Les dates restent des chaînes AAAA-MM-JJ : aucune conversion de fuseau.
pg.types.setTypeParser(pg.types.builtins.DATE, (value) => value);

export function createPool(connectionString = config.databaseUrl()): pg.Pool {
  const pool = new pg.Pool({ connectionString });
  // Une base hébergée ferme les connexions inactives : sans ce gestionnaire, Node s'arrêterait.
  pool.on('error', (error) => console.warn('Connexion à la base fermée :', error.message));
  return pool;
}

export async function transaction<T>(pool: pg.Pool, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
