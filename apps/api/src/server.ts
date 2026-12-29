import { buildApp } from './app';
import { loadConfig, loadEnvFile } from './config';
import { createDatabase } from './db/client';
import { createMailer } from './lib/mailer';
import { purgeExpired } from './plugins/auth';

loadEnvFile();
const config = loadConfig();
const { db, pool } = createDatabase(config.DATABASE_URL);
const app = await buildApp({ config, db, mailer: createMailer(config) });

const purge = setInterval(() => {
  purgeExpired(db).catch((error: unknown) =>
    app.log.error({ err: error }, 'Could not remove expired sign-in data'),
  );
}, 3_600_000);

const stop = async () => {
  clearInterval(purge);
  await app.close();
  await pool.end();
  process.exit(0);
};
process.once('SIGINT', stop);
process.once('SIGTERM', stop);

await app.listen({ host: config.API_HOST, port: config.API_PORT });
