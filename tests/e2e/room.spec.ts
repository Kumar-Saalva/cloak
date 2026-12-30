import { expect, test, type Meet, type TestWindow } from './fixtures';

const LOOP = 8500;
interface Room {
  width: number;
  height: number;
  rgba: Uint8Array;
  captured?: boolean;
}
/** Parts of Cloak that no other test reaches into. */
interface Inside {
  __cloak: {
    debug: { held: number; passed: number };
    cloak: {
      plateKey: string;
      restartMl(): void;
      primary: {
        compositor: { gpu: { gl: WebGL2RenderingContext } } | null;
        copy: object | null;
      };
      ml: { port: MessagePort; request(type: string, ...rest: unknown[]): Promise<Room | null> };
    };
  };
}
interface Painting {
  __cloak: {
    cloak: {
      primary: {
        painted: object | null;
        busy: { painting: boolean };
        compositor: { readRoomSoon(width: number, height: number): Promise<Room> };
      };
    };
  };
}

/** Counts from now on: camera frames and still pictures sent, and the longest time without a new frame. */
const watch = (meet: Meet, ms: number): Promise<{ real: number; still: number; gap: number }> =>
  meet.page.evaluate(async (duration) => {
    const { debug } = (window as unknown as Inside).__cloak;
    const before = { ...debug };
    const v = document.querySelector('video')!;
    let last = performance.now();
    let gap = 0;
    let on = true;
    const tick = (): void => {
      const now = performance.now();
      gap = Math.max(gap, now - last);
      last = now;
      if (on) v.requestVideoFrameCallback(tick);
    };
    v.requestVideoFrameCallback(tick);
    await new Promise((r) => setTimeout(r, duration));
    on = false;
    return { real: debug.passed - before.passed, still: debug.held - before.held, gap };
  }, ms);

const killModels = (meet: Meet): Promise<void> =>
  meet.page.evaluate(() => document.querySelector('iframe[title="Cloak"]')!.remove());

const hide = async (meet: Meet): Promise<void> => {
  await meet.open();
  await meet.capture();
  await meet.learnRoom();
  await meet.intent('vanish');
  await meet.page.waitForTimeout(1200);
};

test('nobody sees the hidden user when the models crash', async ({ meet }) => {
  await hide(meet);
  const seen = watch(meet, 6000);
  await meet.page.waitForTimeout(200);
  const hidden = meet.residue(LOOP);
  await killModels(meet);
  const r = await seen;
  console.log('models crashed:', r);
  expect(r.real).toBe(0);
  expect(r.still).toBeGreaterThan(0);
  expect(r.still).toBeLessThan(45);
  expect(r.gap).toBeLessThan(700);
  expect((await hidden).max).toBeLessThan(0.01);
  expect(await meet.status()).toMatchObject({ still: false, bypassed: false, loaded: true, mode: 'full' });
});

test('nobody sees the hidden user when the models hang', async ({ meet }) => {
  await hide(meet);
  const seen = watch(meet, 7000);
  await meet.page.evaluate(() => {
    const { port } = (window as unknown as Inside).__cloak.cloak.ml;
    port.postMessage = () => undefined;
  });
  const r = await seen;
  console.log('models hung:', r);
  expect(r.real).toBe(0);
  expect(r.still).toBeGreaterThan(0);
  expect(r.gap).toBeLessThan(700);
  expect((await meet.residue(LOOP)).max).toBeLessThan(0.01);
});

test('the still picture ends after three seconds, and at once when the user returns', async ({ meet }) => {
  await hide(meet);
  // Nothing brings the models back.
  await meet.page.evaluate(() => {
    (window as unknown as Inside).__cloak.cloak.restartMl = () => undefined;
  });
  const seen = watch(meet, 5000);
  await killModels(meet);
  await expect.poll(async () => (await meet.status())?.still, { intervals: [50] }).toBe(true);
  const r = await seen;
  console.log('models stayed away:', r);
  // At 30 frames a second: three seconds of stillness, then the camera.
  expect(r.still).toBeGreaterThan(75);
  expect(r.still).toBeLessThan(95);
  expect(r.real).toBeGreaterThan(30);
  expect(r.gap).toBeLessThan(700);
  expect(await meet.status()).toMatchObject({ still: false, mode: 'full' });
});

test('a return is never held up, and neither is a visible user', async ({ meet }) => {
  await hide(meet);
  await meet.page.evaluate(() => {
    (window as unknown as Inside).__cloak.cloak.restartMl = () => undefined;
  });
  await killModels(meet);
  await expect.poll(async () => (await meet.status())?.still, { intervals: [50] }).toBe(true);
  await meet.intent('return');
  await meet.page.waitForTimeout(300);
  const r = await watch(meet, 1000);
  expect(r.still).toBe(0);
  expect(r.real).toBeGreaterThan(20);
});

test.describe('without a photo', () => {
  test('tells how much of the room is known, and keeps it when the graphics chip is reset', async ({
    meet,
  }) => {
    await meet.open();
    await meet.loaded();
    const known = async (): Promise<number> => (await meet.status())?.known ?? 0;
    await expect.poll(known, { timeout: 25_000 }).toBeGreaterThan(0.97);
    const panel = await meet.panel();
    await expect(panel.getByText(/Room known: (9\d|100) %\. You can vanish/)).toBeVisible();
    await panel.close();
    await meet.drawRoom();
    await meet.intent('vanish');
    await expect
      .poll(
        () => meet.page.evaluate(() => (window as unknown as Inside).__cloak.cloak.primary.copy !== null),
        { timeout: 15_000 },
      )
      .toBe(true);
    const seen = watch(meet, 3000);
    await meet.page.evaluate(() =>
      (window as unknown as Inside).__cloak.cloak.primary
        .compositor!.gpu.gl.getExtension('WEBGL_lose_context')!
        .loseContext(),
    );
    // Long before the person has crossed the picture again and shown Cloak the room.
    await meet.page.waitForTimeout(400);
    const after = await meet.residue(1500);
    const r = await seen;
    console.log('graphics reset:', r, after);
    expect(r.real).toBe(0);
    expect(after.max).toBeLessThan(0.02);
    expect(await known()).toBeGreaterThan(0.95);
    // A photo is the whole room, so there is nothing to tell.
    await meet.capture();
    await expect.poll(async () => (await meet.status())?.known, { timeout: 5000 }).toBeNull();
  });
});

test.describe('turned laptop', () => {
  test.use({ footage: 'turn.mjpeg' });
  test('fits the photo to a turned and closer view, and saves it', async ({ meet }) => {
    await meet.open();
    await meet.capture();
    await meet.intent('vanish');
    await expect.poll(async () => (await meet.status())?.capture, { timeout: 25_000 }).toBe('moved');
    await meet.drawRoom([0, 0, 1280, 720], 'turn.png');
    await meet.page.waitForTimeout(700);
    const after = await meet.residue(3500, 'worst-turned');
    console.log('after the turn', after);
    expect(after.max).toBeLessThan(0.02);
    const saved = await meet.page.evaluate(async () => {
      const w = window as unknown as Inside & TestWindow;
      const { ml, plateKey } = w.__cloak.cloak;
      const room = (await ml.request('loadPlate', { key: plateKey }, [], 5000))!;
      const g = new OffscreenCanvas(320, 180).getContext('2d')!;
      const image = new ImageData(new Uint8ClampedArray(room.rgba), room.width, room.height);
      g.drawImage(await createImageBitmap(image, { premultiplyAlpha: 'none' }), 0, 0, 320, 180);
      const { data } = g.getImageData(0, 0, 320, 180);
      let [off, n] = [0, 0];
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3]! < 250) continue;
        n++;
        if (Math.max(...[0, 1, 2].map((k) => Math.abs(data[i + k]! - w.room[i + k]!))) > 24) off++;
      }
      return { captured: room.captured, known: n / (320 * 180), off: off / n };
    });
    console.log('saved', saved);
    expect(saved.captured).toBe(false);
    expect(saved.known).toBeGreaterThan(0.8);
    expect(saved.off).toBeLessThan(0.02);
    // The next call starts from it.
    await meet.goto();
    await meet.open();
    await meet.loaded();
    await expect.poll(async () => (await meet.status())?.capture, { timeout: 5000 }).toBe('moved');
    await expect.poll(async () => (await meet.status())?.known ?? 0, { timeout: 8000 }).toBeGreaterThan(0.8);
  });
});

test.describe('somebody who never moves aside', () => {
  test.use({ footage: 'head-still.mjpeg' });
  test('has the wall behind them painted, until it is switched off', async ({ meet }) => {
    test.setTimeout(150_000);
    await meet.open();
    await meet.loaded();
    await meet.settings({ gestureEnabled: false, paintWall: false });
    const { page } = meet;
    /** The room where it was never seen, as [red, green, blue] of a small picture. */
    const unseen = (): Promise<number[]> =>
      page.evaluate(async () => {
        const { compositor } = (window as unknown as Painting).__cloak.cloak.primary;
        const { rgba } = await compositor.readRoomSoon(160, 90);
        const out: number[] = [];
        for (let i = 0; i < rgba.length; i += 4) if (rgba[i + 3]! < 20) out.push(...rgba.subarray(i, i + 3));
        return out;
      });
    const painted = (): Promise<boolean> =>
      page.evaluate(() => {
        const { painted: last, busy } = (window as unknown as Painting).__cloak.cloak.primary;
        return last !== null && !busy.painting;
      });
    const off = (a: number[], b: number[]): number =>
      a.length === b.length ? a.reduce((sum, v, i) => sum + Math.abs(v - b[i]!), 0) / a.length : NaN;

    await page.waitForTimeout(12_000);
    expect(await painted()).toBe(false);
    const guess = await unseen();
    expect(guess.length).toBeGreaterThan(500);

    await meet.intent('vanish');
    const panel = await meet.panel();
    await panel.getByRole('switch', { name: 'AI paints the wall behind you' }).check();
    await page.bringToFront();
    const seen = watch(meet, 12_000);
    await expect.poll(painted, { timeout: 60_000, intervals: [100] }).toBe(true);
    const early = await unseen();
    await page.waitForTimeout(2000);
    const wall = await unseen();
    const r = await seen;
    console.log('painted:', { early: off(guess, early), late: off(guess, wall) }, r);
    // It comes slowly, and the video goes on meanwhile.
    expect(off(guess, wall)).toBeGreaterThan(2);
    expect(off(guess, early)).toBeLessThan(off(guess, wall) * 0.8);
    expect(r.gap).toBeLessThan(400);
    expect(await meet.status()).toMatchObject({ mode: 'full', bypassed: false, still: false });

    await meet.settings({ paintWall: false });
    await page.waitForTimeout(3000);
    expect(off(guess, await unseen())).toBeLessThan(1);
    expect(await painted()).toBe(false);
  });
});
