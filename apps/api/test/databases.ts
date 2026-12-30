import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { loadEnvFile } from '../src/config';
import { runMigrations } from '../src/db/migrate';

export const migrationsFolder = fileURLToPath(new URL('../drizzle', import.meta.url));

function adminUrl() {
  loadEnvFile();
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL is not set. See README.');
  return url;
}

export async function adminQuery(sql: string) {
  const client = new pg.Client({ connectionString: adminUrl() });
  await client.connect();
  try {
    return await client.query(sql);
  } finally {
    await client.end();
  }
}

/** Tries again while a cleanup process of PostgreSQL is in it, which only an administrator may stop. */
async function dropDatabase(name: string, tries = 20): Promise<void> {
  try {
    await adminQuery(`drop database if exists ${name} with (force)`);
  } catch (error) {
    if ((error as { code?: string }).code !== '42501' || tries <= 1) throw error;
    await new Promise((done) => setTimeout(done, 500));
    await dropDatabase(name, tries - 1);
  }
}

/** Creates a new, randomly named database, so tests never touch existing data. */
export async function createTestDatabase(template?: string) {
  const name = `finora_test_${randomBytes(6).toString('hex')}`;
  await adminQuery(`create database ${name}${template ? ` template ${template}` : ''}`);
  const url = new URL(adminUrl());
  url.pathname = `/${name}`;
  if (!template) await runMigrations(url.href, migrationsFolder);
  return {
    name,
    url: url.href,
    drop: () => dropDatabase(name),
  };
}
