import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  testIgnore: 'live/**', // real sites: npm run test:live
  // Each test launches its own Chromium with a throwaway profile, so tests are independent.
  fullyParallel: true,
  workers: process.env.CI ? 2 : '50%',
  // `dot` keeps output to failures + totals; pass --reporter=list for the full per-test log (PR runs).
  reporter: process.env.CI ? 'list' : 'dot',
  // Each test also launches its own Chromium inside this budget; under full-suite load that can pass 30 s.
  timeout: 60_000,
  // Parallel workers share the CPU with the Node VAD tests; give UI assertions headroom.
  expect: { timeout: 10_000 },
  use: { trace: 'retain-on-failure' },
});
