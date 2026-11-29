import { defineConfig } from '@playwright/test';

// Real streaming sites: one episode at a time, headed (bot checks block headless), no retries.
export default defineConfig({
  testDir: '.',
  workers: 1,
  retries: 0,
  reporter: 'list',
  timeout: 8 * 60_000,
  use: { trace: 'retain-on-failure' },
});
