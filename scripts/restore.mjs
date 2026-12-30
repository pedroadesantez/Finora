// Puts a backup into an empty database: node scripts/restore.mjs <file>
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { databaseUrl, query, run } from './postgres.mjs';

try {
  const [name] = process.argv.slice(2);
  if (!name) throw new Error('Usage: node scripts/restore.mjs <file>');
  const file = resolve(name);
  if (!existsSync(file)) throw new Error(`${file} does not exist.`);
  const url = databaseUrl();
  const tables = query(
    `select count(*) from pg_tables where schemaname not in ('pg_catalog', 'information_schema')`,
    url,
  );
  if (tables !== '0') {
    throw new Error(
      `The database “${new URL(url).pathname.slice(1)}” already has tables. ` +
        'Nothing was changed. Create an empty database and point DATABASE_URL at it.',
    );
  }
  // Everything or nothing.
  run(
    'pg_restore',
    [
      '--no-owner',
      '--no-privileges',
      '--exit-on-error',
      '--single-transaction',
      `--dbname=${new URL(url).pathname.slice(1)}`,
      file,
    ],
    url,
  );
  const [users, entries] = ['users', 'transactions'].map((table) =>
    query(`select count(*) from ${table}`, url),
  );
  console.log(`Restored ${users} users and ${entries} transactions.`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
