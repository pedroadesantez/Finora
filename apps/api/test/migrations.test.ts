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
  // A copy that knows only the first migration, as an installation from phase 1 does.
  folder = await mkdtemp(join(tmpdir(), 'finora-migrations-'));
  await cp(migrationsFolder, folder, { recursive: true });
  const file = join(folder, 'meta/_journal.json');
  const journal = JSON.parse(await readFile(file, 'utf8'));
  journal.entries = journal.entries.slice(0, 1);
  await writeFile(file, JSON.stringify(journal));
});
afterAll(async () => {
  await adminQuery(`drop database if exists ${name} with (force)`);
  await rm(folder, { recursive: true });
});

it('upgrades a phase 1 database, keeps its people and gives them categories', async () => {
  await runMigrations(url, folder);
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(`with u as (
      insert into users (email, password_hash, display_name) values ('a@example.com', 'x', 'Ana') returning id
    ) insert into workspaces (name, kind, base_currency, created_by) select 'Personal', 'personal', 'EUR', id from u`);
    await runMigrations(url, migrationsFolder);
    await runMigrations(url, migrationsFolder);
    const { rows } = await client.query(
      `select u.email, w.name, count(c.id)::int as categories from users u
       join workspaces w on w.created_by = u.id join categories c on c.workspace_id = w.id group by 1, 2`,
    );
    expect(rows).toEqual([{ email: 'a@example.com', name: 'Personal', categories: 15 }]);
  } finally {
    await client.end();
  }
});
