import { existsSync } from 'node:fs';
import type { RemixAnswer, RemixAsk } from '../../src/effects/pixel-remix/session';
import { expect, test, type Meet } from './fixtures';

const SIZE = 96;
/** The solver, as the effect reaches it from Meet's page. */
interface Solver {
  __cloak: {
    cloak: {
      ml: {
        request(type: 'remix', ask: { ask: RemixAsk }, give: [], ms: number): Promise<RemixAnswer>;
        request(type: 'remixEnd', ask: { key: number }, give: [], ms: number): Promise<null>;
      };
    };
  };
}
const workers = async (meet: Meet): Promise<number> => {
  const cdp = await meet.context.browser()?.newBrowserCDPSession();
  if (!cdp) return NaN;
  const { targetInfos } = await cdp.send('Target.getTargets');
  await cdp.detach();
  return targetInfos.filter((t) => t.url.includes('solver.worker')).length;
};

test('the solver keeps up with the video in its own worker, which ends with it', async ({ meet }) => {
  await meet.open();
  await meet.loaded();
  expect(await workers(meet)).toBe(0);
  const r = await frames(meet, false);
  console.log('solver in Chrome:', r);
  expect(r.wrong).toBe(0);
  expect(r.settledMs).toBeLessThan(3000);
  // Between two frames of the video there are 33 ms.
  expect(r.typical).toBeLessThan(15);
  expect(await workers(meet)).toBe(1);
  await frames(meet, true);
  await expect.poll(() => workers(meet)).toBe(0);
  expect((await meet.status())?.bypassed).toBe(false);
});

test.describe('on video', () => {
  test.use({ footage: 'present.mjpeg' });
  test('it takes the place of the user, touches nothing else, and leaves nothing behind', async ({
    meet,
  }) => {
    const errors: string[] = [];
    meet.page.on('console', (m) => {
      if (/Pixel Remix|"remix"/.test(m.text())) errors.push(m.text());
    });
    await meet.open();
    await meet.loaded();
    await meet.settings({ gestureEnabled: false });
    const state = async (): Promise<unknown> => {
      const s = await meet.status();
      return [s?.mode, s?.effects];
    };
    const user = [0.3, 0.3, 0.7, 1];
    const started = performance.now();
    await meet.intent('on:remix');
    await expect.poll(() => meet.changed(user), { timeout: 15_000, intervals: [150] }).toBeGreaterThan(0.2);
    console.log('the picture stands after', Math.round(performance.now() - started), 'ms');
    await meet.page.waitForTimeout(500);
    await meet.film('remix', 2000, 4, 640);
    expect(await meet.changed([0, 0, 0.25, 0.5])).toBeLessThan(0.002);
    expect(await meet.changed([0.75, 0, 1, 0.5])).toBeLessThan(0.002);
    expect(await workers(meet)).toBe(1);

    // It takes turns with hiding and with the avatar.
    await meet.intent('vanish');
    await expect.poll(state).toEqual(['full', []]);
    await meet.intent('on:remix');
    await expect.poll(state).toEqual(['none', ['remix']]);
    await meet.intent('on:avatar');
    await expect.poll(state).toEqual(['none', ['avatar']]);
    await meet.intent('on:remix');
    await expect.poll(state).toEqual(['none', ['remix']]);

    // Off at once in the panel, while the cells still fly home.
    await meet.page.waitForTimeout(4000);
    await meet.intent('off:remix');
    await expect.poll(state).toEqual(['none', []]);
    expect(await meet.changed(user)).toBeGreaterThan(0.2);
    const before = await meet.unprocessed();
    await expect.poll(async () => (await meet.unprocessed()) > before).toBe(true);
    await expect.poll(() => workers(meet)).toBe(0);
    expect((await meet.status())?.bypassed).toBe(false);
    expect(errors).toEqual([]);
  });
});

/** Looks at every answer of the solver on its way to the effect. */
const watchAnswers = (meet: Meet): Promise<void> =>
  meet.page.evaluate(() => {
    const w = window as unknown as Solver & { seen: { wrong: number; shares: number[] } };
    const { ml } = w.__cloak.cloak;
    const real = ml.request.bind(ml) as (...a: unknown[]) => Promise<unknown>;
    let last: Uint16Array | null = null;
    w.seen = { wrong: 0, shares: [] };
    const watched = async (
      type: string,
      payload: { ask: RemixAsk },
      ...rest: unknown[]
    ): Promise<unknown> => {
      if (type !== 'remix') return real(type, payload, ...rest);
      const { cells } = payload.ask;
      const user = Uint8Array.from({ length: cells.length / 4 }, (_, i) => (cells[i * 4 + 3]! > 127 ? 1 : 0));
      const answer = (await real(type, payload, ...rest)) as RemixAnswer;
      const used = [...answer.from].filter((s) => s < user.length);
      const n = user.reduce((sum, v) => sum + v, 0);
      if (used.length !== n || new Set(used).size !== n || used.some((s) => !user[s])) w.seen.wrong++;
      const before = last;
      if (before && answer.settled && n)
        w.seen.shares.push([...answer.from].filter((s, d) => s !== before[d]).length / n);
      if (answer.settled) last = answer.from;
      return answer;
    };
    ml.request = watched as unknown as typeof ml.request;
  });
const answers = (meet: Meet): Promise<{ wrong: number; share: number }> =>
  meet.page.evaluate(() => {
    const { wrong, shares } = (window as unknown as { seen: { wrong: number; shares: number[] } }).seen;
    return { wrong, share: shares.reduce((a, b) => a + b, 0) / shares.length };
  });

for (const [clip, what, most] of [
  // Swaying a little, breathing, and the noise of the camera.
  ['present.mjpeg', 'somebody at a desk', 0.04],
  ['turn.mjpeg', 'a camera that turns', 0.04],
  ['desk-sway.mjpeg', 'somebody who sways from side to side', 0.1],
] as const)
  test.describe(what, () => {
    test.use({ footage: clip });
    test('the cells keep their places', async ({ meet }) => {
      test.skip(!existsSync(`tests/fixtures/${clip}`), 'a private recording');
      const opened = Date.now();
      await meet.open();
      await meet.loaded();
      // The films repeat after 20 s. Without this, how long the models load decides which part is measured, and
      // while the camera is turning most cells have to move.
      await meet.page.waitForTimeout(Math.max(0, opened + 20_000 - Date.now()));
      await meet.settings({ gestureEnabled: false });
      await watchAnswers(meet);
      await meet.intent('on:remix');
      // In flight nothing is improved, and just after it a lot.
      await meet.page.waitForTimeout(6000);
      await meet.page.evaluate(() => {
        (window as unknown as { seen: { shares: number[] } }).seen.shares = [];
      });
      await meet.page.waitForTimeout(5000);
      const r = await answers(meet);
      console.log(what, r);
      expect(r.wrong).toBe(0);
      expect(r.share).toBeLessThan(most);
    });
  });

test.describe('somebody who walks away and comes back', () => {
  test.use({ footage: 'seated.mjpeg' });
  test('the picture goes and comes with them', async ({ meet }) => {
    await meet.open();
    await meet.loaded();
    await meet.settings({ gestureEnabled: false });
    await watchAnswers(meet);
    const user = [0.3, 0.3, 0.7, 1];
    const covered = (): Promise<number> =>
      meet.page.evaluate(() => {
        const { primary } = (
          window as unknown as {
            __cloak: { cloak: { primary: { lastMask: { mask: { coverage: number } } | null } } };
          }
        ).__cloak.cloak;
        return primary.lastMask?.mask.coverage ?? 0;
      });
    const soon = { timeout: 30_000, intervals: [50] };
    await meet.intent('on:remix');
    await expect.poll(() => meet.changed(user), { timeout: 15_000 }).toBeGreaterThan(0.2);
    await expect.poll(covered, soon).toBeLessThan(0.005);
    await meet.page.waitForTimeout(700);
    // Nothing is left standing in the empty room.
    expect(await meet.changed()).toBeLessThan(0.01);
    await expect.poll(covered, soon).toBeGreaterThan(0.05);
    await expect.poll(() => meet.changed(user), { timeout: 2500, intervals: [50] }).toBeGreaterThan(0.2);
    expect((await answers(meet)).wrong).toBe(0);
    expect((await meet.status())?.effects).toEqual(['remix']);
  });
});

/** Somebody who sways, for three seconds after the solver has settled. `off`: only ends the solver. */
const frames = (
  meet: Meet,
  off: boolean,
): Promise<{
  firstMs: number;
  settledMs: number;
  typical: number;
  slowest: number;
  work: number;
  wrong: number;
}> =>
  meet.page.evaluate(
    async ([size, end]) => {
      const { ml } = (window as unknown as Solver).__cloak.cloak;
      const n = size * size;
      const key = 1000;
      const side = 128;
      const rgba = new Uint8Array(side * side * 4);
      let inside = 0;
      for (let i = 0; i < side * side; i++) {
        const [x, y] = [i % side, Math.floor(i / side)];
        const v = 128 + 100 * Math.sin(x / 12) * Math.cos(y / 9);
        const within = Math.hypot(x - 64, (y - 64) * 0.8) < 48;
        if (within) inside++;
        rgba.set([v, v, v, within ? 255 : 0], i * 4);
      }
      const portrait = { size: side, rgba, fill: inside / side ** 2, box: [0.13, 0.04, 0.87, 0.97] as const };
      const ask = (f: number, fresh = false): RemixAsk => {
        const user = new Uint8Array(n * 4);
        const left = 15 + Math.round(8 * Math.sin(f / 10));
        for (let y = 20; y < 90; y++)
          for (let x = left; x < left + 60; x++) {
            const v = 40 + ((((y * 31 + (x - left)) * 7919) % 160) + Math.random() * 4);
            user.set([v, v * 0.9, v * 0.8, 255], (y * size + x) * 4);
          }
        return {
          key,
          size,
          cells: user,
          place: fresh ? { portrait: { ...portrait, box: [...portrait.box] }, at: [48, 88] } : null,
          fresh,
          nearness: 0.3,
          ms: 12,
          polish: true,
          levels: 'auto',
          eyes: false,
        };
      };
      const empty = { firstMs: 0, settledMs: 0, typical: 0, slowest: 0, work: 0, wrong: 0 };
      if (end) {
        await ml.request('remixEnd', { key }, [], 2000);
        return empty;
      }
      const start = performance.now();
      let answer = await ml.request('remix', { ask: ask(0, true) }, [], 20_000);
      const firstMs = performance.now() - start;
      while (!answer.settled) answer = await ml.request('remix', { ask: ask(0) }, [], 5000);
      const settledMs = performance.now() - start;
      const waits: number[] = [];
      let work = 0;
      let wrong = 0;
      for (let f = 1; f <= 90; f++) {
        const asked = performance.now();
        const now = await ml.request('remix', { ask: ask(f) }, [], 5000);
        waits.push(performance.now() - asked);
        work += now.took / 90;
        const used = [...now.from].filter((s) => s < n);
        if (used.length !== 4200 || new Set(used).size !== 4200) wrong++;
        await new Promise((r) => setTimeout(r, Math.max(0, 33 - (performance.now() - asked))));
      }
      waits.sort((a, b) => a - b);
      return { firstMs, settledMs, typical: waits[45]!, slowest: waits[89]!, work, wrong };
    },
    [SIZE, off] as const,
  );
