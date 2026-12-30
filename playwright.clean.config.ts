import base from './playwright.config';

/** The zipped release build in a new Chrome profile. Run by `pnpm test:clean`. */
export default { ...base, testDir: 'tests/clean', workers: 1 };
