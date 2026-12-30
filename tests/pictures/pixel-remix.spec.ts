import { expect, test } from '@playwright/test';
import { build } from 'vite';
import type { Params } from '../../src/effects/types';
import type { Report } from './pixel-remix-bench';

test.use({
  launchOptions: {
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--force-color-profile=srgb'],
  },
});

const ways: [what: string, id: string, params: Params, moves: boolean][] = [
  ['still', 'remix', {}, false],
  ['moving', 'remix', {}, true],
  ['raw pixels, moving', 'remix', { style: 'raw' }, true],
  ['dots, small and evened out', 'remix', { style: 'dots', cells: '128', levels: 'strong' }, false],
  ['head only, moving', 'remixhead', {}, true],
];
for (const [what, id, params, moves] of ways)
  test(`Pixel Remix is made of the user alone and touches nothing else (${what})`, async ({ page }) => {
    const built = await build({
      configFile: false,
      logLevel: 'error',
      build: {
        write: false,
        minify: false,
        lib: { entry: 'tests/pictures/pixel-remix-bench.ts', formats: ['iife'], name: 'b' },
      },
    });
    const [output] = Array.isArray(built) ? built : [built];
    if (!output || !('output' in output)) throw new Error('no bundle');
    await page.setContent('<!doctype html><title>bench</title>');
    await page.addScriptTag({
      content: output.output.map((o) => (o.type === 'chunk' ? o.code : '')).join(''),
    });
    const r = await page.evaluate(
      ([m, i, p]) =>
        (
          window as unknown as { remixBench: { run(m: boolean, i: string, p: Params): Promise<Report> } }
        ).remixBench.run(m, i, p),
      [moves, id, params] as const,
    );
    console.log(what, r);
    expect(r).toMatchObject({ frames: 80, touched: 0, tainted: 0, wrong: 0 });
    // A cell at the edge that comes or goes is half transparent for a moment.
    // Between dots the wall is meant to be seen, and their edges are soft.
    if (params.style !== 'dots') expect(r.greenish).toBeLessThan(0.0001);
    // The cells land where the settled picture has them.
    if (!moves) expect(r.jump).toBeLessThan(0.01);
    expect(r.changes).toBeLessThan(moves ? 0.1 : 0.04);
  });
