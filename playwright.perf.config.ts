import base from './playwright.config';

export default { ...base, testDir: 'tests/perf', workers: 1 };
