// Manages a private PostgreSQL cluster in .local/pgdata for development and tests.
// It never connects to, or changes, any other PostgreSQL server on this machine.
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const local = join(root, '.local');
const data = join(local, 'pgdata');
const port = process.env.FINORA_PG_PORT ?? '5433';
const exe = process.platform === 'win32' ? '.exe' : '';
const [command, flag] = process.argv.slice(2);

function binDir() {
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
  const found = candidates.find((dir) => dir && existsSync(join(dir, `initdb${exe}`)));
  if (!found) {
    throw new Error(
      'PostgreSQL programs not found. Install PostgreSQL 16+ or set PG_BIN to its bin folder.',
    );
  }
  return found;
}
const bin = (name) => join(binDir(), name + exe);
const running = () =>
  spawnSync(bin('pg_ctl'), ['status', '-D', data], { stdio: 'ignore' }).status === 0;

function start() {
  if (running()) return console.log('Local database is already running.');
  const result = spawnSync(
    bin('pg_ctl'),
    ['start', '-w', '-D', data, '-l', join(local, 'postgres.log')],
    { stdio: 'ignore' },
  );
  if (result.status !== 0) throw new Error('Database did not start. See .local/postgres.log');
  console.log('Local database started.');
}

function setup() {
  const envFile = join(root, '.env');
  if (existsSync(data)) {
    console.log('.local/pgdata already exists; leaving it as it is.');
    return start();
  }
  if (existsSync(envFile)) {
    throw new Error('.env already exists, so setup stopped rather than overwrite it. See README.');
  }
  mkdirSync(local, { recursive: true });
  const secret = () => randomBytes(24).toString('hex');
  const adminPassword = secret();
  const appPassword = secret();
  const passwordFile = join(local, 'superuser-password');
  writeFileSync(passwordFile, adminPassword, { mode: 0o600 });
  execFileSync(
    bin('initdb'),
    [
      '-D',
      data,
      '-U',
      'postgres',
      '--auth=scram-sha-256',
      `--pwfile=${passwordFile}`,
      '-E',
      'UTF8',
      '--locale=C',
    ],
    { stdio: ['ignore', 'ignore', 'inherit'] },
  );
  writeFileSync(
    join(data, 'postgresql.conf'),
    `${readFileSync(join(data, 'postgresql.conf'), 'utf8')}\nport = ${port}\nlisten_addresses = 'localhost'\n`,
  );
  start();
  const psql = (sql) =>
    execFileSync(
      bin('psql'),
      ['-h', 'localhost', '-p', port, '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q'],
      {
        input: sql,
        env: { ...process.env, PGPASSWORD: adminPassword },
        stdio: ['pipe', 'inherit', 'inherit'],
      },
    );
  // CREATEDB lets the tests create and drop their own throwaway databases.
  psql(`CREATE ROLE finora LOGIN CREATEDB PASSWORD '${appPassword}';`);
  psql('CREATE DATABASE finora_dev OWNER finora;');
  const url = (db) => `postgres://finora:${appPassword}@localhost:${port}/${db}`;
  const example = readFileSync(join(root, '.env.example'), 'utf8');
  writeFileSync(
    envFile,
    example
      .replace(/^DATABASE_URL=.*$/m, `DATABASE_URL=${url('finora_dev')}`)
      .replace(/^TEST_DATABASE_URL=.*$/m, `TEST_DATABASE_URL=${url('postgres')}`),
    { mode: 0o600 },
  );
  console.log('Created the finora_dev database and wrote .env');
}

try {
  if (command === 'setup') setup();
  else if (command === 'start') {
    if (existsSync(data)) start();
    else if (flag !== '--if-present') throw new Error('No local database yet. Run: pnpm db:setup');
  } else if (command === 'stop') {
    if (existsSync(data) && running()) {
      execFileSync(bin('pg_ctl'), ['stop', '-D', data, '-m', 'fast'], { stdio: 'ignore' });
    }
    console.log('Local database stopped.');
  } else throw new Error('Usage: local-db.mjs setup | start [--if-present] | stop');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
