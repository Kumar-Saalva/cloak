import { existsSync } from 'node:fs';
import type { Drawing } from '../../src/effects/drawing';
import { expect, test } from '../e2e/fixtures';
import { score, WRITTEN } from '../writing';

/** Here and not with the other browser tests, because the fewer looks at the hand, the more gets lost. */
type Page = { __cloak: { cloak: { drawing: Drawing; onHands(...a: unknown[]): void } }; answers: number[] };

test.describe('the writing video', () => {
  test.use({ footage: 'writing.mjpeg' });
  test.skip(() => !existsSync('tests/fixtures/writing.mjpeg'), 'needs the writing video');

  for (const [name, ...others] of [['alone'], ['with aurora and rain', 'on:aurora', 'on:rain']] as const)
    test(`comes out as it was written, ${name}`, async ({ meet }) => {
      await meet.open();
      await meet.loaded();
      for (const intent of others) await meet.intent(intent);
      await meet.intent('on:draw');
      await meet.page.evaluate(() => {
        const w = window as unknown as Page;
        const { cloak } = w.__cloak;
        const real = cloak.onHands.bind(cloak);
        w.answers = [];
        cloak.onHands = (...a) => {
          w.answers.push(performance.now());
          real(...a);
        };
      });
      // The video starts and ends with a rest, so everything between two long pauses is one round of it.
      const rest = (written: boolean): Promise<unknown> =>
        meet.page.waitForFunction(
          (some) => {
            const { drawing } = (window as unknown as Page).__cloak.cloak;
            const idle = performance.now() / 1000 - drawing.wroteAt;
            return drawing.lines.length > (some ? 0 : -1) && idle > 1.7 && idle < 60;
          },
          written,
          { polling: 50, timeout: 40_000 },
        );
      await rest(false);
      await meet.intent('erase');
      const from = await meet.page.evaluate(() => performance.now());
      await rest(true);
      const { lines, answers, gap } = await meet.page.evaluate((start) => {
        const w = window as unknown as Page;
        const seen = w.answers.filter((t) => t > start);
        return {
          lines: w.__cloak.cloak.drawing.lines.map((l) => l.points),
          answers: ((seen.length - 1) * 1000) / (seen.at(-1)! - seen[0]!),
          gap: Math.max(...seen.slice(1).map((t, i) => t - seen[i]!)),
        };
      }, from);
      await meet.film(`writing-${name.replaceAll(' ', '-')}`, 60, 1, 960);
      const s = score(lines);
      console.log(name, s, `${answers.toFixed(1)} answers a second, longest gap ${gap.toFixed(0)} ms`);
      expect(s.lines).toBe(WRITTEN);
      expect(s.missing).toBeLessThan(0.04);
      expect(s.extra).toBeLessThan(0.01);
      expect(s.most).toBeLessThan(6);
      expect(answers).toBeGreaterThan(20);
    });
});
