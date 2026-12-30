// Finds the PostgreSQL programs, and runs them without showing the password to other processes.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const exe = process.platform === 'win32' ? '.exe' : '';

/** The newest installed version that has the program. PG_BIN comes first. */
export function program(name) {
  const candidates = [process.env.PG_BIN];
  for (const base of [
    'C:/Program Files/PostgreSQL',
    '/usr/lib/postgresql',
    '/Library/PostgreSQL',
  ]) {
    if (!existsSync(base)) continue;
    const versions = readdirSync(base).sort((a, b) => Number(b) - Number(a));
    candidates.push(...versions.map((v) => join(base, v, 'bin')));
  }
  candidates.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin');
  candidates.push(...(process.env.PATH ?? '').split(delimiter));
  const found = candidates.find((dir) => dir && existsSync(join(dir, name + exe)));
  if (!found) {
    throw new Error(
      `The PostgreSQL program ${name} was not found. Install PostgreSQL 16+ or set PG_BIN to its bin folder.`,
    );
  }
  return join(found, name + exe);
}

/** DATABASE_URL, from the environment or the .env file next to this folder. */
export function databaseUrl() {
  const file = join(root, '.env');
  if (existsSync(file)) process.loadEnvFile(file);
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set.');
  return process.env.DATABASE_URL;
}

/** Runs a program against a database. Arguments are visible to other users, so the address is not one. */
export function run(name, args, address, options = {}) {
  const url = new URL(address);
  const env = {
    ...process.env,
    PGHOST: decodeURIComponent(url.hostname),
    PGPORT: url.port || '5432',
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
  };
  const mode = url.searchParams.get('sslmode');
  if (mode) env.PGSSLMODE = mode;
  const result = spawnSync(program(name), args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    ...options,
    env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${name} failed: ${(result.stderr ?? '').trim().slice(0, 2000)}`);
  }
  return result.stdout.trim();
}
export const query = (sql, address) =>
  run('psql', ['-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-c', sql], address);
