import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: './test/global-setup.ts',
    maxWorkers: 4,
    testTimeout: 15_000,
    hookTimeout: 30_000,
  },
});
