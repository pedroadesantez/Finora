import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: true,
  workers: 5,
  // For a whole test. Some open a dozen pages, and each single check still has 5 seconds.
  timeout: 90_000,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:4100',
    // Uses the installed Chrome. Set PW_CHANNEL=chromium after `npx playwright install chromium` to change that.
    channel: process.env.PW_CHANNEL ?? 'chrome',
    // Finora is made for phones. Animations are off, so nothing is tested halfway through one.
    viewport: { width: 390, height: 844 },
    contextOptions: { reducedMotion: 'reduce' },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
