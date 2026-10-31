import { defineConfig } from '@playwright/test'

/**
 * Browser-level smoke tests for the plugin's browser half.
 *
 * Uses the system Chrome by default (no browser download); override with
 * PLAYWRIGHT_CHANNEL=chromium when a bundled browser is installed.
 * Run against a freshly built plugin: npm run build && npm run test:e2e.
 */
export default defineConfig({
  testDir: 'test/e2e',
  testIgnore: 'global-setup.ts',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  workers: 1,
  retries: process.env.CI === undefined ? 0 : 1,
  globalSetup: './test/e2e/global-setup.ts',
  reporter: [['list']],
  use: {
    channel: process.env.PLAYWRIGHT_CHANNEL ?? 'chrome',
    headless: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
})
