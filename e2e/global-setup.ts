import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { createTestDatabase } from '../apps/api/test/databases';

const PORT = '4100';
export const OUTBOX = resolve('.local/e2e-outbox');

/** Runs the built app against a new, empty database and removes both afterwards. */
export default async function setup() {
  if (!existsSync('apps/api/dist/server.js') || !existsSync('apps/web/dist/index.html')) {
    throw new Error('Run `pnpm build` before the browser tests.');
  }
  mkdirSync(OUTBOX, { recursive: true });
  const database = await createTestDatabase();
  const server = spawn(process.execPath, ['apps/api/dist/server.js'], {
    stdio: ['ignore', 'inherit', 'inherit'],
    env: {
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_URL: database.url,
      APP_ORIGIN: `http://localhost:${PORT}`,
      API_HOST: 'localhost',
      API_PORT: PORT,
      WEB_DIST: resolve('apps/web/dist'),
      OUTBOX_DIR: OUTBOX,
      SMTP_URL: '',
      // Lets each test present its own address. See helpers.ts.
      TRUST_PROXY_HOPS: '1',
      LOG_LEVEL: 'error',
    },
  });
  const teardown = async () => {
    if (server.exitCode === null) {
      const exited = new Promise((done) => server.once('exit', done));
      server.kill();
      await exited;
    }
    await database.drop();
  };
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) break;
    const ready = await fetch(`http://localhost:${PORT}/api/v1/health/ready`).catch(() => null);
    if (ready?.ok) return teardown;
    await new Promise((done) => setTimeout(done, 100));
  }
  await teardown();
  throw new Error('The app did not start.');
}
