import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDatabase } from './client';

/** `patience` is how long to wait for another deployment, in milliseconds. */
export async function runMigrations(
  connectionString: string,
  migrationsFolder: string,
  patience = 60_000,
) {
  const { db, pool } = createDatabase(connectionString, 2, 0);
  try {
    // Two deployments starting together must not migrate at the same time. The lock belongs to a
    // transaction, not to the connection: a connection pooler keeps connections open after the app
    // has left, and a lock left on one would make every later deployment wait forever.
    await db.transaction(async (tx) => {
      await tx.execute(`set local lock_timeout = ${Number(patience)}`);
      await tx.execute('select pg_advisory_xact_lock(727402)');
      await migrate(db, { migrationsFolder });
    });
  } finally {
    await pool.end();
  }
}
