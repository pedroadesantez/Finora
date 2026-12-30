// Builds Finora into release/, a folder that runs on its own: pnpm release
import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { root } from './postgres.mjs';

const target = join(root, 'release');
const marker = join(target, 'RELEASE');
const run = (command) => execSync(command, { cwd: root, stdio: 'inherit' });
const output = (command) => execSync(command, { cwd: root, encoding: 'utf8' }).trim();

try {
  if (existsSync(target) && !existsSync(marker)) {
    throw new Error('release/ was not made by this script, so it was left alone.');
  }
  if (existsSync(join(target, '.env'))) {
    throw new Error('release/.env exists. Move it away first: a new release replaces the folder.');
  }
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target);
  writeFileSync(marker, 'incomplete\n');
  run('pnpm build');
  // The exact versions from the lock file, which are the tested ones, as real folders instead of
  // links, so that the release can be copied to another computer.
  run(
    'pnpm --filter @finora/api deploy --prod --config.inject-workspace-packages=true --config.node-linker=hoisted release/apps/api',
  );
  cpSync(join(root, 'apps/web/dist'), join(target, 'apps/web/dist'), { recursive: true });
  for (const name of ['postgres.mjs', 'backup.mjs', 'restore.mjs']) {
    cpSync(join(root, 'scripts', name), join(target, 'scripts', name));
  }
  cpSync(join(root, '.env.production.example'), join(target, '.env.example'));
  cpSync(join(root, 'docs/deployment.md'), join(target, 'README.md'));
  const changed = output('git status --porcelain') ? ' with uncommitted changes' : '';
  writeFileSync(
    marker,
    `Finora ${output('git rev-parse --short HEAD')}${changed}\n` +
      `Built ${new Date().toISOString()} for ${process.platform} ${process.arch}, Node ${process.versions.node}\n`,
  );
  console.log(`\nThe release is in ${target}`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
