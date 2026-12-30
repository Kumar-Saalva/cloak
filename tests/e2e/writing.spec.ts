import type { Drawing } from '../../src/effects/drawing';
import type { Point } from '../../src/shared/ml-protocol';
import { curl, point } from '../hand-poses';
import { expect, test, type Meet } from './fixtures';

type Page = { __cloak: { cloak: { drawing: Drawing } } };
const wait = (meet: Meet, ms: number): Promise<void> => meet.page.waitForTimeout(ms);

/** Moves a made-up finger along a way, then curls it. */
async function trace(meet: Meet, way: Point[]): Promise<void> {
  for (const tip of way) {
    await meet.setHands([point(tip)]);
    await wait(meet, 60);
  }
  await meet.setHands([curl(way.at(-1)!, 0.8)]);
  await wait(meet, 250);
  await meet.setHands([]);
}

test('a drawing turns round for others after a pause, survives the camera, and a circle opens the portal', async ({
  meet,
}) => {
  await meet.open();
  await meet.loaded();
  await meet.fakeHands();
  await meet.page.evaluate(() => {
    const own = document.querySelector('video')!;
    own.style.transform = 'rotateY(180deg)';
  });
  const scale = (): Promise<string> =>
    meet.page.evaluate(() => getComputedStyle(document.querySelector('video')!).scale);
  const lines = (): Promise<number> =>
    meet.page.evaluate(() => (window as unknown as Page).__cloak.cloak.drawing.lines.length);
  await meet.intent('colour:draw=#ff3b3b');
  // An L: its foot shows which way round it is.
  await trace(meet, [
    ...Array.from({ length: 10 }, (_, i): Point => [0.1, 0.2 + 0.05 * i]),
    ...Array.from({ length: 6 }, (_, i): Point => [0.1 + 0.03 * (i + 1), 0.65]),
  ]);
  expect(await lines()).toBe(1);
  expect(await scale()).toBe('none');
  await wait(meet, 200);
  await meet.film('drawn', 60, 1, 960);
  const [left, right]: [number[], number[]] = [
    [0.07, 0.25, 0.13, 0.55],
    [0.25, 0.25, 0.31, 0.55],
  ];
  const ink = (box: number[]): Promise<number> => meet.changed(box);
  expect(await ink(left)).toBeGreaterThan(0.15);
  await expect.poll(scale, { timeout: 4000 }).toBe('-1 1');
  await wait(meet, 500);
  await meet.film('drawn-turned', 60, 1, 960);
  await expect.poll(() => ink(right), { timeout: 2000 }).toBeGreaterThan(0.15);
  await expect.poll(() => ink(left), { timeout: 2000 }).toBeLessThan(0.05);
  // The camera starts anew, as when Meet changes it. The drawing stays.
  await meet.open();
  await wait(meet, 1500);
  expect(await lines()).toBe(1);

  await meet.settings({ effectParams: { draw: { portal: true } } });
  await trace(
    meet,
    Array.from({ length: 33 }, (_, i): Point => {
      const a = (i / 32) * 2 * Math.PI;
      return [0.65 + (0.2 * Math.sin(a) * 9) / 16, 0.45 - 0.2 * Math.cos(a)];
    }),
  );
  await expect.poll(async () => (await meet.status())?.effects).toContain('portal');
  expect(await lines()).toBe(1);
  await wait(meet, 800);
  await meet.film('drawn-portal', 60, 1, 960);
});
