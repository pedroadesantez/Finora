import { fileURLToPath } from 'node:url';
import { loadConfig, loadEnvFile } from './config';
import { runMigrations } from './db/migrate';

loadEnvFile();
await runMigrations(
  loadConfig().DATABASE_URL,
  fileURLToPath(new URL('../drizzle', import.meta.url)),
);
console.log('Database is up to date.');
