// Saves the whole database to one file: node scripts/backup.mjs <folder> [how many to keep]
import { chmodSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { databaseUrl, run } from './postgres.mjs';

try {
  const [folder, keepText = '30'] = process.argv.slice(2);
  const keep = Number(keepText);
  if (!folder || !Number.isInteger(keep) || keep < 1) {
    throw new Error('Usage: node scripts/backup.mjs <folder> [how many to keep, 30 by default]');
  }
  const url = databaseUrl();
  const target = resolve(folder);
  mkdirSync(target, { recursive: true, mode: 0o700 });
  const time = new Date().toISOString().slice(0, 19).replaceAll(':', '-');
  const file = join(target, `finora-${time}.dump`);
  const part = `${file}.part`;
  try {
    run('pg_dump', ['--format=custom', '--no-owner', '--no-privileges', `--file=${part}`], url);
    chmodSync(part, 0o600);
    // Reading its contents proves that the file is complete.
    const list = run('pg_restore', ['--list', part], url);
    if (!list.includes('TABLE DATA public transactions')) {
      throw new Error('The backup has no transactions table, so it was not kept.');
    }
    renameSync(part, file);
  } catch (error) {
    rmSync(part, { force: true });
    throw error;
  }
  console.log(`Saved ${file} (${(statSync(file).size / 1024).toFixed(0)} KB)`);
  // Only files this script made, and only after a new one was saved.
  const own = readdirSync(target)
    .filter((name) => /^finora-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.dump$/.test(name))
    .sort();
  for (const name of own.slice(0, -keep)) {
    rmSync(join(target, name));
    console.log(`Removed the old backup ${name}`);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
