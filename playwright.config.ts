import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  outputDir: 'test-results/e2e',
  timeout: 100_000,
  // Each test drives its own browser and GPU context; more would measure contention, not Cloak.
  workers: 2,
  fullyParallel: true,
  reporter: 'list',
});
