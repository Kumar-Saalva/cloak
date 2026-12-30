import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { cloakCamera, expect, MIC, test, type Meet, type TestWindow } from './fixtures';
import { noise, RATE, rng, wav } from '../snap-sample';

const wait = (meet: Meet, ms: number): Promise<void> => meet.page.waitForTimeout(ms);
const stop = (meet: Meet): Promise<void> =>
  meet.page.evaluate(() => (window as unknown as TestWindow).stream.getTracks().forEach((t) => t.stop()));
/** Waits until someone is in the picture. */
const present = (meet: Meet): Promise<void> =>
  expect.poll(async () => (await meet.visible()).area, { timeout: 15_000 }).toBeGreaterThan(0.1);

test.describe('seated', () => {
  test.use({ footage: 'seated.mjpeg' });

  test('each mode hides the right part', async ({ meet }) => {
    await meet.open();
    await meet.capture();
    await meet.learnRoom();
    await present(meet);
    await wait(meet, 500);
    const all = await meet.visible();
    const look: Record<string, { area: number; x: number; y: number }> = {};
    for (const mode of ['vanish', 'predator', 'head', 'headless', 'clothes', 'teleport'] as const) {
      // The clip starts over every 12 s, with nobody in it at first. Six modes do not fit into one round.
      if (mode === 'headless') {
        await meet.intent('normal');
        await expect.poll(async () => (await meet.visible()).area, { timeout: 15_000 }).toBeLessThan(0.01);
        await present(meet);
        await wait(meet, 500);
      }
      await meet.intent(mode);
      await wait(meet, 1300);
      look[mode] = await meet.visible();
      await meet.film(`mode-${mode}`, 100, 1);
    }
    console.log({ all, ...look });
    expect(look.vanish!.area).toBeLessThan(0.005);
    expect(look.predator!.area).toBeLessThan(0.05);
    expect(look.head!.area).toBeGreaterThan(all.area * 0.05);
    expect(look.head!.area).toBeLessThan(all.area * 0.3);
    expect(look.head!.y).toBeLessThan(all.y - 0.15);
    expect(look.headless!.area).toBeGreaterThan(all.area * 0.6);
    expect(look.headless!.y).toBeGreaterThan(all.y);
    expect(look.clothes!.area).toBeLessThan(all.area * 0.35);
    // Less than before, since a dark suit in front of the dark shelf hardly differs from it.
    expect(look.teleport!.area).toBeGreaterThan(all.area * 0.4);
    expect(Math.abs(look.teleport!.x - all.x)).toBeGreaterThan(0.2);
  });

  test('every transition ends fully hidden, and its return fully visible', async ({ meet }) => {
    await meet.open();
    await meet.capture();
    await meet.learnRoom();
    for (const transition of ['shimmer', 'dust', 'sparkle', 'glitch'] as const) {
      await meet.settings({ transition });
      await present(meet);
      await meet.intent('vanish');
      await meet.film(`t-${transition}`, transition === 'dust' ? 2300 : 1300, 8);
      // A slow computer may start a little later.
      await expect
        .poll(async () => (await meet.visible()).area, {
          timeout: 1000,
          intervals: [100],
          message: transition,
        })
        .toBeLessThan(0.005);
      await meet.intent('return');
      await meet.film(`t-${transition}-back`, transition === 'dust' ? 2300 : 1300, 8);
      await present(meet);
    }
  });
});

test('learns the room without a photo, and keeps it when the camera restarts', async ({ meet }) => {
  await meet.open();
  await meet.loaded();
  await meet.drawRoom();
  // One loop in which the person crosses the picture.
  await wait(meet, 8500);
  await meet.intent('vanish');
  await wait(meet, 1000);
  const hidden = await meet.residue(8500, 'worst-learned');
  await stop(meet);
  await meet.open();
  await meet.page.waitForFunction(() => document.querySelector('video')!.currentTime > 0.1);
  const reopened = await meet.residue(8500, 'worst-reopened');
  console.log({ hidden, reopened }, (await meet.status())?.capture);
  expect(hidden.max).toBeLessThan(0.02);
  expect(reopened.max).toBeLessThan(0.02);
});

test.describe('never an empty room', () => {
  test.use({ footage: 'present.mjpeg' });
  test('fills what it cannot know from the surroundings', async ({ meet }) => {
    await meet.open();
    await meet.loaded();
    await meet.drawRoom();
    await wait(meet, 4000);
    const before = await meet.visible();
    await meet.intent('vanish');
    await wait(meet, 1500);
    await meet.film('guessed', 200, 1);
    const after = await meet.visible();
    console.log({ before, after });
    // The guess cannot be exact, but it must be room-coloured, not person-coloured.
    expect(after.area).toBeLessThan(before.area * 0.1);
  });
});

test.describe('bumped laptop', () => {
  test.use({ footage: 'bump.mjpeg' });
  test('notices, and lines the photo up with the new view', async ({ meet }) => {
    await meet.open();
    await meet.capture();
    await meet.intent('vanish');
    await expect.poll(async () => (await meet.status())?.capture, { timeout: 25_000 }).toBe('moved');
    await meet.drawRoom([60, 34, 1220, 686]);
    await wait(meet, 3000);
    const after = await meet.residue(3000, 'worst-bumped');
    console.log('after the bump', after);
    expect(after.max).toBeLessThan(0.02);
  });
});

test.describe('tilted laptop', () => {
  test.use({ footage: 'tilt.mjpeg' });
  test('keeps what it learned about the room behind a person who never moved away', async ({ meet }) => {
    await meet.open();
    await meet.loaded();
    await meet.drawRoom([0, 0, 1280, 720], 'tilt.png');
    // Until the view has been the first one, empty, and then tilted. The wall is plain at the very middle,
    // so the edge of the floor on the far left tells them apart.
    const tilted = (): Promise<boolean> =>
      meet.page.evaluate(() => {
        const w = window as unknown as TestWindow;
        const now = w.grab();
        const i = (135 * 320 + 3) * 4;
        return Math.abs((now[i + 1] ?? 0) - (w.room[i + 1] ?? 0)) < 20;
      });
    await expect.poll(tilted, { timeout: 30_000, intervals: [50] }).toBe(true);
    await expect.poll(tilted, { timeout: 30_000, intervals: [50] }).toBe(false);
    await wait(meet, 4500);
    await meet.intent('vanish');
    await expect.poll(tilted, { timeout: 30_000, intervals: [50] }).toBe(true);
    await wait(meet, 2500);
    const after = await meet.residue(4000, 'worst-tilted');
    console.log('after the tilt', after);
    expect(after.max).toBeLessThan(0.02);
  });
});

test.describe('lights', () => {
  test.use({ footage: 'lights.mjpeg' });
  test('stays hidden while the light is dimmed', async ({ meet }) => {
    await meet.open();
    await meet.capture();
    await meet.intent('vanish');
    // The photo shows the bright room, so follow the switch and compare against the dimmed drawing.
    const brightness = (): Promise<number> =>
      meet.page.evaluate(() => (window as unknown as TestWindow).grab()[1] ?? 0);
    const lit = await brightness();
    await expect.poll(brightness, { timeout: 25_000, intervals: [50] }).toBeLessThan(lit - 20);
    await meet.film('lights', 1600, 8);
    const area = await meet.page.evaluate(() => {
      const now = (window as unknown as TestWindow).grab();
      // The person stands in front of plain wall: compare with the wall right above their head.
      const at = (x: number, y: number): number[] => [0, 1, 2].map((k) => now[(y * 320 + x) * 4 + k] ?? 0);
      const wall = at(160, 15);
      let off = 0;
      for (let y = 30; y < 135; y++)
        for (let x = 100; x < 220; x++)
          if (Math.max(...at(x, y).map((v, k) => Math.abs(v - wall[k]!))) > 24) off++;
      return off / (105 * 120);
    });
    console.log('visible after dimming', area, (await meet.status())?.capture);
    expect(area).toBeLessThan(0.02);
  });
});

test.describe('magic cloth', () => {
  test.use({ footage: 'cloth.mjpeg' });
  test('hides what the green cloth covers, without any model', async ({ meet }) => {
    await meet.open();
    // Again if the cloth hid the person well enough to pass for an empty room.
    await expect(async () => {
      await meet.capture();
      await meet.learnRoom();
    }).toPass({ timeout: 60_000 });
    await meet.intent('chroma');
    // Once the cloth is up, the body's middle is room and the head is still there.
    await expect
      .poll(async () => (await meet.visible([0.36, 0.5, 0.6, 0.9])).area, { timeout: 20_000 })
      .toBeGreaterThan(0.9);
    await expect
      .poll(async () => (await meet.visible([0.36, 0.5, 0.6, 0.9])).area, { timeout: 8000 })
      .toBeLessThan(0.02);
    await meet.film('mode-chroma', 100, 1);
    expect((await meet.visible([0.4, 0.15, 0.6, 0.35])).area).toBeGreaterThan(0.3);
  });
});

test.describe('ordinary towel', () => {
  test.use({ footage: 'towel.mjpeg' });
  test('works after scanning a pale striped one', async ({ meet }) => {
    await meet.open();
    await meet.loaded();
    const white = (): Promise<boolean> =>
      meet.page.evaluate(() => {
        const now = (window as unknown as TestWindow).grab();
        const i = (110 * 320 + 160) * 4;
        return Math.min(now[i] ?? 0, now[i + 1] ?? 0, now[i + 2] ?? 0) > 170;
      });
    // The towel hides the person well enough to pass for an empty room, so the photo is timed: the towel is up
    // from 5 to 15 s of the clip, the clip starts again after 16, with an empty room for 2.5, and the countdown takes 3.
    await expect(async () => {
      await expect.poll(white, { timeout: 20_000, intervals: [50] }).toBe(false);
      await expect.poll(white, { timeout: 20_000, intervals: [50] }).toBe(true);
      await wait(meet, 8500);
      await meet.capture();
      await meet.learnRoom();
    }).toPass({ timeout: 60_000 });
    const belly = [0.36, 0.5, 0.6, 0.9];
    await expect.poll(white, { timeout: 20_000, intervals: [50] }).toBe(true);
    await expect.poll(white, { timeout: 20_000, intervals: [50] }).toBe(false);
    // 2.5 s of empty room, then someone without the towel for as long.
    await present(meet);
    await meet.command({ type: 'scanCloth' });
    await expect.poll(async () => (await meet.status())?.mode, { timeout: 12_000 }).toBe('chroma');
    // The next time the towel goes up.
    await expect
      .poll(async () => (await meet.visible([0.4, 0.15, 0.6, 0.35])).area, {
        timeout: 15_000,
        intervals: [100],
      })
      .toBeLessThan(0.02);
    // Not all of it: the white shirt has the colour of the towel.
    await expect.poll(async () => (await meet.visible(belly)).area, { timeout: 20_000 }).toBeGreaterThan(0.7);
    await expect.poll(async () => (await meet.visible(belly)).area, { timeout: 9000 }).toBeLessThan(0.02);
    await meet.film('mode-towel', 100, 1);
    // The face stays. Grey hair has the colour of the towel and does not.
    expect((await meet.visible([0.4, 0.15, 0.6, 0.35])).area).toBeGreaterThan(0.2);
  });
});

test.describe('hands', () => {
  test.use({ footage: 'victory.mjpeg' });
  test('hides the hand and little else', async ({ meet }) => {
    // The clip shows a whole photo of a hand: so much new in view that Cloak would rightly drop its room
    // photo and learn again.
    await meet.settings({ gestureEnabled: false, progressive: false });
    await meet.open();
    await meet.capture();
    await meet.learnRoom();
    await meet.intent('hands');
    const palm = [0.42, 0.4, 0.54, 0.7];
    const around = [0.28, 0.12, 0.34, 0.4];
    // The mode has started, and then a hand comes into an empty picture.
    await wait(meet, 1500);
    await expect
      .poll(async () => (await meet.visible(around)).area, { timeout: 10_000, intervals: [50] })
      .toBeLessThan(0.1);
    await expect
      .poll(async () => (await meet.visible(around)).area, { timeout: 10_000 })
      .toBeGreaterThan(0.8);
    await wait(meet, 700);
    await meet.film('mode-hands', 100, 1);
    const palms: number[] = [];
    for (let i = 0; i < 12; i++) {
      palms.push((await meet.visible(palm)).area);
      await wait(meet, 60);
    }
    console.log('palm visible', palms.map((v) => v.toFixed(2)).join(' '));
    expect(Math.max(...palms)).toBeLessThan(0.02);
    expect((await meet.visible(around)).area).toBeGreaterThan(0.8);
  });
});

test.describe('waving', () => {
  test.use({ footage: 'waving.mjpeg' });
  test('a quick hand stays hidden', async ({ meet }) => {
    await meet.settings({ gestureEnabled: false, progressive: false });
    await meet.open();
    await meet.capture();
    await meet.learnRoom();
    await meet.intent('hands');
    const shown: number[] = [];
    // One loop of the clip, 2.5 s of which are empty.
    const end = Date.now() + 8500;
    await meet.film('waving-start', 100, 1);
    while (Date.now() < end) {
      shown.push((await meet.visible()).area);
      await wait(meet, 30);
    }
    await meet.film('waving', 4000, 12);
    await meet.intent('return');
    await wait(meet, 1200);
    const whole: number[] = [];
    for (let i = 0; i < 100; i++) {
      whole.push((await meet.visible()).area);
      await wait(meet, 60);
    }
    const hand = Math.max(...whole);
    const visible = shown.filter((v) => v > hand * 0.25).length / shown.length;
    console.log('hand area', hand, 'share of time that a quarter or more of it shows', visible);
    expect(visible).toBeLessThan(0.1);
  });
});

test.describe('finger snap', () => {
  const sound = 'test-results/snaps.wav';
  test.use({ sound, footage: 'seated.mjpeg' });
  test.beforeAll(async () => {
    const r = rng(11);
    const s = new Float32Array(RATE * 5).map(() => noise(r) * 0.002);
    // A real snap at 1 s, and at 3 s a clink of dishes, which is just as sudden.
    for (const [name, at] of [
      ['snap', 1],
      ['clink', 3],
    ] as const) {
      const file = await readFile(`tests/fixtures/${name}.wav`);
      const from = file.indexOf('data') + 8;
      for (let i = 0; from + i * 2 + 1 < file.length; i++)
        s[RATE * at + i] = (s[RATE * at + i] ?? 0) + file.readInt16LE(from + i * 2) / 32768;
    }
    await mkdir('test-results', { recursive: true });
    await writeFile(sound, wav(s));
  });
  test('turns the person to dust, the next snap brings them back, and dishes do nothing', async ({
    meet,
  }) => {
    await meet.settings({ snapEnabled: true });
    await meet.open({ audio: { deviceId: { exact: MIC } }, video: cloakCamera() });
    await meet.loaded();
    const mode = async (): Promise<string | undefined> => (await meet.status())?.mode;
    // The sound model loads once snapping is on.
    await expect.poll(mode, { timeout: 40_000 }).toBe('full');
    const at: number[] = [];
    let last = await mode();
    const end = Date.now() + 18_000;
    while (Date.now() < end) {
      const now = await mode();
      if (now !== last) at.push(Date.now());
      last = now;
      await wait(meet, 50);
    }
    const gaps = at.slice(1).map((t, i) => t - (at[i] ?? 0));
    console.log('ms between mode changes', gaps);
    expect(gaps.length).toBeGreaterThanOrEqual(2);
    // One snap every 5 s in the recording, each heard exactly once, and the clinks ignored.
    for (const g of gaps) expect(Math.abs(g - 5000)).toBeLessThan(700);
    const used = await meet.page.evaluate(
      () => (window as unknown as { __cloak: { cloak: { transition: string } } }).__cloak.cloak.transition,
    );
    expect(used).toBe('dust');
  });
});

test('the Panel button opens one panel window, which controls the call', async ({ meet }) => {
  await meet.open();
  await meet.loaded();
  await meet.settings({ onboarded: true });
  // The bar is in a closed shadow root, so its button is clicked by position.
  const press = async (): Promise<void> => {
    await meet.page.bringToFront();
    await wait(meet, 700);
    await meet.page.mouse.click(503, 36);
  };
  const opened = meet.context.waitForEvent('page', { timeout: 10_000 });
  await press();
  const panel = await opened;
  await panel.getByRole('button', { name: 'Predator' }).click();
  await expect.poll(async () => (await meet.status())?.mode).toBe('predator');
  await panel.screenshot({ path: 'test-results/panel-window.png' });
  await press();
  await wait(meet, 1000);
  expect(meet.context.pages().filter((p) => p.url().includes('sidepanel'))).toHaveLength(1);
});

test('Alt+H shows and hides the debug overlay', async ({ meet }) => {
  await meet.open();
  await meet.loaded();
  const overlay = meet.page.locator('cloak-hud');
  await meet.page.keyboard.press('Alt+KeyH');
  await expect(overlay).toHaveCount(1);
  await meet.intent('vanish');
  await wait(meet, 2500);
  await meet.page.screenshot({ path: 'test-results/hud.png' });
  await meet.page.keyboard.press('Alt+KeyH');
  await expect(overlay).toHaveCount(0);
});

test('two Meet tabs work side by side', async ({ meet }) => {
  await meet.open();
  await meet.loaded();
  const second = await meet.context.newPage();
  await second.goto('https://meet.google.com/cloak-two');
  await second.mouse.click(600, 400);
  const mode = (page: typeof second): Promise<string> =>
    page.evaluate(() => (window as unknown as TestWindow).__cloak.cloak.mode);
  await second.evaluate((c) => (window as unknown as TestWindow).open(c), { video: cloakCamera() });
  await expect
    .poll(
      () =>
        second.evaluate(
          () =>
            (window as unknown as { __cloak: { cloak: { ml: { ready: boolean } } } }).__cloak.cloak.ml.ready,
        ),
      { timeout: 30_000 },
    )
    .toBe(true);
  await second.evaluate(() =>
    (window as unknown as { __cloak: { cloak: { act(i: string): void } } }).__cloak.cloak.act('vanish'),
  );
  expect([await mode(meet.page), await mode(second)]).toEqual(['none', 'full']);
  const frames = (): Promise<number> =>
    second.evaluate(() => (window as unknown as TestWindow).__cloak.debug.processed);
  const from = await frames();
  await second.waitForTimeout(2000);
  expect((await frames()) - from).toBeGreaterThan(20);
});
