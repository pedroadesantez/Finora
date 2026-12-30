import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema';

/** `limit` ends queries that take longer, in milliseconds. Migrations have none. */
export function createDatabase(connectionString: string, max = 10, limit = 30_000) {
  const pool = new pg.Pool({
    connectionString,
    max,
    connectionTimeoutMillis: 5_000,
    statement_timeout: limit,
    idle_in_transaction_session_timeout: limit,
  });
  // Without a listener, an error on an idle connection would crash the process.
  pool.on('error', (error) => console.error('Idle database connection failed:', error.message));
  return { db: drizzle(pool, { schema }), pool };
}

export type Database = ReturnType<typeof createDatabase>['db'];
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
export type Queryable = Database | Transaction;
