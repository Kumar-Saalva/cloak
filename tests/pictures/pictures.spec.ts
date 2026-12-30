import { expect, test, type Page } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { build } from 'vite';
import { EFFECTS } from '../../src/effects';

/**
 * Compares every effect, mode and transition with a saved picture of it. After a change that is meant to
 * look different, look at the new pictures in test-results/pictures-now and run with UPDATE_PICTURES=1.
 */
interface Bench {
  modes: string[];
  start(): void;
  effect(id: string, seconds: number): Promise<string>;
  mode(name: string): Promise<string>;
}
const REFERENCE = 'tests/pictures/reference';
const NOW = 'test-results/pictures-now';
/** After this long an effect has faded in, and those that play once are at their best. */
const SECONDS = 1.2;
/** Blocks of 4x4 pixels may differ by this much (of 255) before they count as different. */
const TOLERANCE = 8;
/** So many of them may, for the edges of letters and small movements. */
const MOST = 0.002;
const PARTS = 4;
const MODES = 'vanish ghost predator head headless clothes fade shimmer dust sparkle glitch'.split(' ');

test.use({
  launchOptions: {
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--force-color-profile=srgb'],
  },
});

let code = '';
test.beforeAll(async () => {
  const built = await build({
    configFile: false,
    logLevel: 'error',
    build: {
      write: false,
      minify: false,
      lib: { entry: 'tests/pictures/bench.ts', formats: ['iife'], name: 'b' },
    },
  });
  const [output] = Array.isArray(built) ? built : [built];
  if (!output || !('output' in output)) throw new Error('no bundle');
  code = output.output.map((o) => (o.type === 'chunk' ? o.code : '')).join('');
});

async function open(page: Page): Promise<void> {
  const files: Record<string, [string, string | Buffer]> = {
    '/': ['text/html', '<!doctype html><title>bench</title>'],
    '/bench.js': ['text/javascript; charset=utf-8', code],
    '/fonts/noto-color-emoji.woff2': ['font/woff2', await readFile('public/fonts/noto-color-emoji.woff2')],
  };
  await page.route('http://localhost/**', (r) => {
    const [contentType, body] = files[new URL(r.request().url()).pathname] ?? ['text/plain', ''];
    return r.fulfill({ contentType, body });
  });
  await page.goto('http://localhost/');
  await page.addScriptTag({ url: '/bench.js' });
  await page.evaluate(() => (window as unknown as { bench: Bench }).bench.start());
}

/** Share of the 4x4 blocks that clearly differ. */
const compare = (page: Page, a: string, b: string): Promise<number> =>
  page.evaluate(
    async ([one, two, tolerance]) => {
      const read = async (b64: string): Promise<ImageData> => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes]));
        const g = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
        g.drawImage(bitmap, 0, 0);
        return g.getImageData(0, 0, bitmap.width, bitmap.height);
      };
      const [x, y] = [await read(one), await read(two)];
      if (x.width !== y.width || x.height !== y.height) return 1;
      const [cols, rows] = [x.width >> 2, x.height >> 2];
      const sums = new Float32Array(cols * rows * 3);
      for (let i = 0; i < x.data.length; i++) {
        if (i % 4 === 3) continue;
        const p = i >> 2;
        const [col, row] = [(p % x.width) >> 2, Math.floor(p / x.width) >> 2];
        if (col < cols && row < rows) sums[(row * cols + col) * 3 + (i % 4)]! += x.data[i]! - y.data[i]!;
      }
      let off = 0;
      for (let b = 0; b < sums.length; b += 3)
        if (Math.max(...[0, 1, 2].map((k) => Math.abs(sums[b + k]!))) / 16 > tolerance) off++;
      return off / (cols * rows);
    },
    [a, b, TOLERANCE] as const,
  );

/** Returns what is wrong with it, or nothing. */
async function check(page: Page, name: string, now: string): Promise<string[]> {
  await writeFile(`${NOW}/${name}.webp`, Buffer.from(now, 'base64'));
  const file = `${REFERENCE}/${name}.webp`;
  if (process.env.UPDATE_PICTURES) await writeFile(file, Buffer.from(now, 'base64'));
  const before = await readFile(file, 'base64').catch(() => null);
  if (!before) return [`${name}: no saved picture`];
  const off = await compare(page, before, now);
  if (process.env.SHOW_PICTURES) console.log(name, `${(off * 100).toFixed(2)}%`);
  return off > MOST ? [`${name}: ${(off * 100).toFixed(1)}% differs`] : [];
}

for (let part = 0; part < PARTS; part++)
  test(`every effect looks as it did (${part + 1} of ${PARTS})`, async ({ page }) => {
    await mkdir(NOW, { recursive: true });
    await open(page);
    const wrong: string[] = [];
    for (const { id, seconds = Infinity } of EFFECTS.filter((_, i) => i % PARTS === part)) {
      const at = Math.min(SECONDS, seconds * 0.4);
      const now = await page.evaluate(
        ([e, s]) => (window as unknown as { bench: Bench }).bench.effect(e, s),
        [id, at] as const,
      );
      wrong.push(...(await check(page, `fx-${id}`, now)));
    }
    expect(wrong).toEqual([]);
  });

test('every mode and transition looks as it did', async ({ page }) => {
  await mkdir(NOW, { recursive: true });
  await open(page);
  const wrong: string[] = [];
  for (const name of MODES) {
    const now = await page.evaluate((m) => (window as unknown as { bench: Bench }).bench.mode(m), name);
    wrong.push(...(await check(page, `mode-${name}`, now)));
  }
  expect(wrong).toEqual([]);
});
