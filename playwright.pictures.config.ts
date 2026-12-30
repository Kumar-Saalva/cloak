import base from './playwright.config';

/** Every effect against its saved picture. Drawn without a graphics chip, so any computer gets the same. */
export default {
  ...base,
  testDir: 'tests/pictures',
  outputDir: 'test-results/pictures',
  workers: 4,
};
