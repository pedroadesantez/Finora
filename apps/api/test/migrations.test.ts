import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { runMigrations } from '../src/db/migrate';
import { adminQuery, migrationsFolder } from './databases';

const name = `finora_test_upgrade_${process.pid}`;
let folder: string;
let url: string;
beforeAll(async () => {
  await adminQuery(`create database ${name}`);
  const address = new URL(process.env.TEST_DATABASE_URL!);
  address.pathname = `/${name}`;
  url = address.href;
  folder = await mkdtemp(join(tmpdir(), 'finora-migrations-'));
});
afterAll(async () => {
  await adminQuery(`drop database if exists ${name} with (force)`);
  await rm(folder, { recursive: true });
});

/** Migrates with only the first migrations, as an older installation has. */
async function migrateTo(count: number) {
  await cp(migrationsFolder, folder, { recursive: true });
  const file = join(folder, 'meta/_journal.json');
  const journal = JSON.parse(await readFile(file, 'utf8'));
  journal.entries = journal.entries.slice(0, count);
  await writeFile(file, JSON.stringify(journal));
  await runMigrations(url, folder);
}

it('upgrades from every earlier phase and keeps the records', async () => {
  await migrateTo(1);
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(`with u as (
      insert into users (email, password_hash, display_name) values ('a@example.com', 'x', 'Ana') returning id
    ) insert into workspaces (name, kind, base_currency, created_by) select 'Personal', 'personal', 'EUR', id from u`);
    await migrateTo(2);
    await client.query(`with a as (
      insert into accounts (workspace_id, name, type_code, currency, opening_balance, opening_date)
      select id, 'Daily', 'checking', 'EUR', 100, '2026-01-01' from workspaces returning id, workspace_id
    ) insert into transactions (workspace_id, account_id, currency, kind, status, amount, occurred_on, description)
      select workspace_id, id, 'EUR', 'expense', 'posted', -40, '2026-01-02', 'Market' from a`);
    await migrateTo(3);
    await migrateTo(4);
    await migrateTo(5);
    await migrateTo(6);
    await migrateTo(7);
    await migrateTo(8);
    await migrateTo(9);
    await migrateTo(10);
    await migrateTo(11);
    await runMigrations(url, migrationsFolder);
    await runMigrations(url, migrationsFolder);
    const entries = await client.query(
      `select a.name, t.description, t.amount from transactions t join accounts a on a.id = t.account_id`,
    );
    expect(entries.rows).toEqual([{ name: 'Daily', description: 'Market', amount: '-40.0000' }]);
    const { rows } = await client.query(
      `select u.email, w.name, count(c.id)::int as categories from users u
       join workspaces w on w.created_by = u.id join categories c on c.workspace_id = w.id group by 1, 2`,
    );
    expect(rows).toEqual([{ email: 'a@example.com', name: 'Personal', categories: 15 }]);
    const purposes = await client.query(
      `select purpose, count(*)::int as n from categories group by 1 order by 1`,
    );
    expect(purposes.rows).toEqual([
      { purpose: 'need', n: 7 },
      { purpose: 'want', n: 4 },
      { purpose: null, n: 4 },
    ]);
  } finally {
    await client.end();
  }
});

it('waits only so long for another deployment, and not for a connection it left open', async () => {
  const other = new pg.Client({ connectionString: url });
  await other.connect();
  try {
    await other.query('begin');
    await other.query('select pg_advisory_xact_lock(727402)');
    await expect(runMigrations(url, migrationsFolder, 200)).rejects.toMatchObject({
      cause: { code: '55P03' },
    });
    // The connection stays open, as it does in a connection pooler.
    await other.query('commit');
    await runMigrations(url, migrationsFolder, 200);
    // Two at once take turns.
    await Promise.all([runMigrations(url, migrationsFolder), runMigrations(url, migrationsFolder)]);
    const { rows } = await other.query(
      `select count(*)::int as n from pg_locks where locktype = 'advisory'
       and database = (select oid from pg_database where datname = current_database())`,
    );
    expect(rows).toEqual([{ n: 0 }]);
  } finally {
    await other.end();
  }
});
