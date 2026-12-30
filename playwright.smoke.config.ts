import base from './playwright.config';

/** Needs the internet: opens Google's own page, signed out. */
export default { ...base, testDir: 'tests/smoke', workers: 1 };
