import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: './test/global-setup.ts',
    maxWorkers: 4,
    testTimeout: 15_000,
    // Dropping a database makes PostgreSQL flush to disk, which is slow on a busy Windows machine.
    hookTimeout: 120_000,
  },
});
