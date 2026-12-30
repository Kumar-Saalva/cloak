import { existsSync } from 'node:fs';
import { expect, test, type Meet, type TestWindow } from './fixtures';

/** A real desk, from private screenshots: see scripts/make-desk.mjs. Skipped where they are missing. */
test.skip(() => !existsSync('tests/fixtures/desk-sway.mjpeg'), 'needs private footage');

/** Where the clip is, in seconds: from the cells along the top edge of the camera's own, unedited picture. */
const clock = (meet: Meet): Promise<number> =>
  meet.page.evaluate(async () => {
    const w = window as unknown as TestWindow & {
      raw?: HTMLVideoElement;
      rawG?: OffscreenCanvasRenderingContext2D;
    };
    if (!w.raw) {
      const v = document.createElement('video');
      v.srcObject = new MediaStream([w.__cloak.cloak.primary!.real.clone()]);
      v.muted = true;
      await v.play();
      w.raw = v;
      w.rawG = new OffscreenCanvas(320, 180).getContext('2d', { willReadFrequently: true })!;
    }
    w.rawG!.drawImage(w.raw, 0, 0, 320, 180);
    const top = w.rawG!.getImageData(0, 0, 320, 1).data;
    let n = 0;
    for (let b = 0; b < 10; b++) if ((top[(b * 32 + 16) * 4 + 1] ?? 0) > 128) n |= 1 << b;
    return n / 10;
  });
/** Waits until the clip is between two moments. */
const until = (meet: Meet, from: number, to: number): Promise<void> =>
  expect
    .poll(
      async () => {
        const t = await clock(meet);
        return t >= from && t <= to;
      },
      { timeout: 60_000, intervals: [50] },
    )
    .toBe(true);
/** Share of a box that differs from the true room by more than `far`, with the overall light evened out. */
const wrong = (meet: Meet, box: number[], far: number): Promise<number> =>
  meet.page.evaluate(
    ([[x0, y0, x1, y1], limit]) => {
      const { grab, room } = window as unknown as TestWindow;
      const now = grab();
      const shift = [0, 1, 2].map((k) => {
        const d: number[] = [];
        for (let i = k; i < now.length; i += 28) d.push((now[i] ?? 0) - (room[i] ?? 0));
        return d.sort((a, b) => a - b)[d.length >> 1] ?? 0;
      });
      let off = 0;
      let n = 0;
      for (let y = Math.round(y0! * 180); y < y1! * 180; y++)
        for (let x = Math.round(x0! * 320); x < x1! * 320; x++, n++) {
          const i = (y * 320 + x) * 4;
          if (
            Math.max(...[0, 1, 2].map((k) => Math.abs((now[i + k] ?? 0) - (room[i + k] ?? 0) - shift[k]!))) >
            limit
          )
            off++;
        }
      return off / n;
    },
    [box, far] as const,
  );
const watch = async (meet: Meet, box: number[], far: number, from: number, to: number): Promise<number[]> => {
  await until(meet, from, to);
  const out: number[] = [];
  while ((await clock(meet)) < to && (await clock(meet)) >= from) {
    out.push(await wrong(meet, box, far));
    await meet.page.waitForTimeout(100);
  }
  return out;
};
const show = (v: number[]): string => v.map((x) => (x * 100).toFixed(1)).join(' ');
/** Not the time code, nor the lowest part: what is behind a seated person there is anyone's guess. */
const ALL = [0, 0.06, 1, 0.7];

test.describe('seated at a desk', () => {
  test.use({ footage: 'desk-sway.mjpeg' });
  test('vanishes without a photo, also through a nudge of the screen', async ({ meet }) => {
    await meet.open();
    await meet.loaded();
    await until(meet, 0, 2);
    await until(meet, 6, 6.5);
    await meet.intent('vanish');
    await until(meet, 8, 8.5);
    await meet.drawRoom([0, 0, 1280, 720], 'desk-before.png');
    const filming = meet.film('desk-sway', 16_000, 16);
    const before = await watch(meet, ALL, 45, 8, 12.5);
    await meet.drawRoom([0, 0, 1280, 720], 'desk-sway.png');
    // The movement ends at 13.5.
    const nudged = await watch(meet, ALL, 45, 14.2, 16);
    const after = await watch(meet, ALL, 45, 17, 24);
    await filming;
    console.log(
      `wrong, % of the picture\n before ${show(before)}\n just nudged ${show(nudged)}\n after ${show(after)}`,
    );
    expect(Math.max(...before)).toBeLessThan(0.05);
    expect(Math.max(...nudged)).toBeLessThan(0.05);
    expect(Math.max(...after)).toBeLessThan(0.05);
  });
});

test.describe('waving at a desk', () => {
  test.use({ footage: 'desk-wave.mjpeg' });
  test('the waving hand stays hidden and the face stays', async ({ meet }) => {
    await meet.open();
    await meet.loaded();
    // Gestures are on, as they are by default, but the hand in the clip happens to make the sign.
    await meet.page.evaluate(() => {
      const w = window as unknown as { __cloak: { cloak: { onGestures: () => void } } };
      w.__cloak.cloak.onGestures = () => undefined;
    });
    await meet.intent('return');
    await meet.drawRoom([0, 0, 1280, 720], 'desk-wave.png');
    await until(meet, 0, 1);
    await until(meet, 1.4, 1.9);
    await meet.intent('hands');
    // Where only the hand is, not the arm.
    const box = [0.62, 0.2, 1, 0.55];
    const filming = meet.film('desk-wave', 9500, 16);
    const still = await watch(meet, box, 24, 3, 4.4);
    const waving = await watch(meet, box, 24, 4.6, 13.5);
    await filming;
    const face = await wrong(meet, [0.42, 0.45, 0.56, 0.75], 24);
    console.log(`hand showing, % of its area\n still ${show(still)}\n waving ${show(waving)}\n face ${face}`);
    expect(Math.max(...still)).toBeLessThan(0.02);
    expect(waving.filter((v) => v > 0.02).length / waving.length).toBeLessThan(0.1);
    expect(face).toBeGreaterThan(0.6);
  });
});

test.describe('towel at a desk', () => {
  test.use({ footage: 'desk-towel.mjpeg' });
  test('a dull towel vanishes; hair, eyes and headphones do not', async ({ meet }) => {
    await meet.open();
    await meet.loaded();
    await meet.drawRoom([0, 0, 1280, 720], 'desk-towel.png');
    await until(meet, 0, 1);
    await until(meet, 4.5, 5);
    await meet.command({ type: 'scanCloth' });
    await expect.poll(async () => (await meet.status())?.mode, { timeout: 12_000 }).toBe('chroma');
    const filming = meet.film('desk-towel', 9000, 16);
    await until(meet, 15.5, 17);
    // Without the cloth nothing is hidden, so this is the person as they are.
    const person = await meet.page.evaluate(() => {
      const w = window as unknown as TestWindow;
      const real = w.__cloak.cloak.primary!.real.clone();
      const v = document.createElement('video');
      v.srcObject = new MediaStream([real]);
      v.muted = true;
      return v.play().then(async () => {
        await new Promise((r) => setTimeout(r, 300));
        const g = new OffscreenCanvas(320, 180).getContext('2d')!;
        g.drawImage(v, 0, 0, 320, 180);
        const raw = g.getImageData(0, 0, 320, 180).data;
        const now = w.grab();
        real.stop();
        let off = 0;
        for (let i = 0; i < raw.length; i += 4) if (Math.abs(raw[i + 1]! - now[i + 1]!) > 30) off++;
        return off / (raw.length / 4);
      });
    });
    const towel = await watch(meet, [0.32, 0.4, 0.66, 0.9], 45, 19, 22.5);
    await filming;
    console.log(`changed without the towel ${(person * 100).toFixed(2)}%\n towel area wrong ${show(towel)}`);
    expect(person).toBeLessThan(0.01);
    expect(Math.max(...towel)).toBeLessThan(0.1);
  });
});

test.describe('a flashlight at a desk', () => {
  test.use({ footage: 'desk-torch.mjpeg' });
  test('no outline while it shines, nor after', async ({ meet }) => {
    await meet.open();
    await meet.loaded();
    await until(meet, 0, 2);
    await until(meet, 6, 6.5);
    await meet.intent('vanish');
    await until(meet, 9, 9.5);
    await meet.drawRoom([0, 0, 1280, 720], 'desk-lit.png');
    const filming = meet.film('desk-torch', 16_000, 16);
    const lit = await watch(meet, ALL, 45, 11.5, 14.5);
    await meet.drawRoom([0, 0, 1280, 720], 'desk-torch.png');
    const after = await watch(meet, ALL, 45, 16, 25);
    await filming;
    console.log(`wrong, % of the picture\n lit ${show(lit)}\n after ${show(after)}`);
    expect(Math.max(...lit)).toBeLessThan(0.05);
    expect(Math.max(...after)).toBeLessThan(0.05);
  });
});
