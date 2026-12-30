import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDatabase } from './client';

export async function runMigrations(connectionString: string, migrationsFolder: string) {
  const { db, pool } = createDatabase(connectionString, 1, 0);
  try {
    // Session lock: two deployments starting together must not migrate at the same time.
    await pool.query('select pg_advisory_lock(727401)');
    await migrate(db, { migrationsFolder });
  } finally {
    await pool.end();
  }
}
