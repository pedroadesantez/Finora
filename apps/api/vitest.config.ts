import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: './test/global-setup.ts',
    maxWorkers: 4,
    // Creating and dropping a database makes PostgreSQL flush to disk, which is slow on a busy
    // Windows machine. A few tests do that themselves.
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
