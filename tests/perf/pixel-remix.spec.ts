import { expect, test, type Meet, type TestWindow } from '../e2e/fixtures';

const measure = (
  meet: Meet,
  ms: number,
): Promise<{ fps: number; slowest: number | undefined; rawFrames: number }> =>
  meet.page.evaluate(async (duration) => {
    const { debug } = (window as unknown as TestWindow).__cloak;
    const v = document.querySelector('video')!;
    const gaps: number[] = [];
    const passed = debug.passed;
    const start = performance.now();
    for (let last = start; last - start < duration;) {
      await new Promise((next) => v.requestVideoFrameCallback(next));
      const now = performance.now();
      gaps.push(now - last);
      last = now;
    }
    gaps.sort((a, b) => a - b);
    return {
      fps: (gaps.length * 1000) / (performance.now() - start),
      slowest: gaps.at(-1),
      rawFrames: debug.passed - passed,
    };
  }, ms);

test.describe('somebody at a desk', () => {
  test.use({ footage: 'present.mjpeg' });
  test('Pixel Remix, flying and settled', async ({ meet }) => {
    await meet.open();
    await meet.loaded();
    await meet.intent('on:remix');
    await expect
      .poll(() => meet.changed([0.3, 0.3, 0.7, 1]), { timeout: 15_000, intervals: [100] })
      .toBeGreaterThan(0.1);
    const flying = await measure(meet, 1500);
    console.log('Pixel Remix, flying', { ...flying, addedMs: (await meet.status())?.frameMs });
    await meet.page.waitForTimeout(3000);
    const settled = await measure(meet, 8000);
    console.log('Pixel Remix, settled', { ...settled, addedMs: (await meet.status())?.frameMs });
    expect(flying.fps).toBeGreaterThanOrEqual(22);
    expect(settled.fps).toBeGreaterThanOrEqual(25);
    expect(settled.rawFrames).toBe(0);
  });

  // Raw pixels look at the camera for every pixel, and the brightness is changed for every one too.
  for (const [id, params] of [
    ['remix', { cells: '128', style: 'raw', levels: 'strong', tint: 25 }],
    ['remixhead', { style: 'raw', levels: 'strong' }],
  ] as const)
    test(`${id} with everything that costs time`, async ({ meet }) => {
      await meet.settings({ effectParams: { [id]: params } });
      await meet.open();
      await meet.loaded();
      await meet.intent(`on:${id}`);
      await meet.page.waitForTimeout(6000);
      const settled = await measure(meet, 8000);
      const status = await meet.status();
      console.log(id, { ...settled, addedMs: status?.frameMs });
      expect(status?.effects).toEqual([id]);
      expect(settled.fps).toBeGreaterThanOrEqual(25);
      expect(settled.rawFrames).toBe(0);
    });
});
