import { mkdir, writeFile } from 'node:fs/promises';
import { fist, hand, point } from '../hand-poses';
import { RATE, wav } from '../snap-sample';
import type { Point } from '../../src/shared/ml-protocol';
import { cloakCamera, expect, MIC, test, type Meet, type TestWindow } from './fixtures';

const SILENCE = 'test-results/silence-strings.wav';
test.beforeAll(async () => {
  await mkdir('test-results', { recursive: true });
  await writeFile(SILENCE, wav(new Float32Array(RATE * 4)));
});
test.use({ sound: SILENCE });

const wait = (meet: Meet, ms: number): Promise<void> => meet.page.waitForTimeout(ms);
/** The loudest moment of what others hear. */
const loudest = (meet: Meet, ms: number): Promise<number> =>
  meet.page.evaluate(async (duration) => {
    const w = window as unknown as TestWindow & { ear?: AnalyserNode };
    if (!w.ear) {
      const ctx = new AudioContext();
      await ctx.resume();
      w.ear = new AnalyserNode(ctx, { fftSize: 4096 });
      ctx.createMediaStreamSource(new MediaStream(w.stream.getAudioTracks())).connect(w.ear);
      await new Promise((r) => setTimeout(r, 300));
    }
    const buf = new Float32Array(4096);
    let most = 0;
    const end = performance.now() + duration;
    while (performance.now() < end) {
      w.ear.getFloatTimeDomainData(buf);
      most = Math.max(most, ...buf.map(Math.abs));
      await new Promise((r) => setTimeout(r, 40));
    }
    return most;
  }, ms);
const strings = (meet: Meet): Promise<{ note: number; hit: object | null }[]> =>
  meet.page.evaluate(() => [
    ...(
      window as unknown as {
        __cloak: { cloak: { strings: { strings: { note: number; hit: object | null }[] } } };
      }
    ).__cloak.cloak.strings.strings,
  ]);
/** Thumb and index tip meet at `at`. */
function pinch(at: Point): Point[] {
  const points = hand([at[0] - 0.035, at[1] + 0.18]);
  points[4] = [at[0] + 0.002, at[1] + 0.003];
  points[8] = [at[0] - 0.002, at[1] - 0.003];
  return points;
}
/** The index finger passes over all of the picture. */
async function strum(meet: Meet): Promise<void> {
  for (let i = 0; i <= 14; i++) {
    await meet.setHands([point([0.06 + i * 0.063, 0.5])]);
    await wait(meet, 60);
  }
  await meet.setHands([]);
}
const start = async (meet: Meet, params = {}): Promise<void> => {
  await meet.settings({ effectParams: { strings: params } });
  await meet.open({ audio: { deviceId: { exact: MIC } }, video: cloakCamera() });
  await meet.loaded();
  await meet.fakeHands();
  await meet.intent('on:strings');
  await wait(meet, 500);
};

test('a harp in the air is seen and heard by others, and stops', async ({ meet }) => {
  await start(meet, { begin: 'harp' });
  expect(await strings(meet)).toHaveLength(8);
  expect(await meet.changed([0.1, 0.25, 0.9, 0.75])).toBeGreaterThan(0.02);
  expect(await loudest(meet, 500)).toBeLessThan(0.002);

  const heard = loudest(meet, 1600);
  await strum(meet);
  await meet.film('strings', 60, 1, 960);
  const most = await heard;
  expect(most).toBeGreaterThan(0.1);
  expect(most).toBeLessThan(0.95);
  expect((await strings(meet)).every((s) => s.hit)).toBe(true);

  // A fist is no hand sign now but deletes the string that it stays on, and "clear" and "undo" are about strings.
  const mode = (await meet.status())?.mode;
  await meet.setHands([fist([0.5, 0.6])]);
  await wait(meet, 1500);
  expect((await meet.status())?.effects).toEqual(['strings']);
  expect((await meet.status())?.mode).toBe(mode);
  expect(await strings(meet)).toHaveLength(7);
  await meet.setHands([]);
  await meet.intent('erase');
  expect(await strings(meet)).toHaveLength(0);
  await wait(meet, 1200);
  expect(await loudest(meet, 300)).toBeLessThan(0.002);
  await meet.intent('undo');
  expect(await strings(meet)).toHaveLength(7);
  await meet.intent('undo');
  expect(await strings(meet)).toHaveLength(8);

  // The pen takes their place, and nothing sounds any more.
  await meet.intent('on:draw');
  await expect.poll(async () => (await meet.status())?.effects).toEqual(['draw']);
  await wait(meet, 500);
  const quiet = loudest(meet, 1200);
  await strum(meet);
  expect(await quiet).toBeLessThan(0.002);
  expect((await meet.status())?.bypassed).toBe(false);
});

test('two pinching hands make a string, and a finger plays it', async ({ meet }) => {
  await start(meet);
  expect(await strings(meet)).toHaveLength(0);
  for (let i = 0; i <= 16; i++) {
    const far = 0.03 + Math.max(0, i - 4) * 0.02;
    await meet.setHands([pinch([0.5, 0.45 - far]), pinch([0.5, 0.45 + far])]);
    await wait(meet, 60);
  }
  await wait(meet, 300);
  await meet.film('strings-making', 60, 1, 960);
  const made = loudest(meet, 900);
  await meet.setHands([hand([0.5, 0.4]), hand([0.5, 0.9])]);
  await wait(meet, 200);
  await meet.setHands([]);
  expect(await made).toBeGreaterThan(0.05);
  expect(await strings(meet)).toHaveLength(1);
  await wait(meet, 3200);
  const played = loudest(meet, 1300);
  await strum(meet);
  expect(await played).toBeGreaterThan(0.05);

  const panel = await meet.panel('Effects');
  await panel.locator('summary', { hasText: 'Celebrate and gestures' }).click();
  await panel.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(async () => (await strings(meet)).length).toBe(0);
  await panel.screenshot({ path: 'test-results/panel-strings.png', fullPage: true });
});

test('without Cloak Mic it says so', async ({ meet }) => {
  await meet.open();
  await meet.loaded();
  await meet.page.evaluate(() => {
    const w = window as unknown as { __cloak: { cloak: { toast(t: string): void } }; told: string[] };
    const { cloak } = w.__cloak;
    const real = cloak.toast.bind(cloak);
    w.told = [];
    cloak.toast = (t) => {
      w.told.push(t);
      real(t);
    };
  });
  await meet.intent('on:strings');
  await expect
    .poll(() => meet.page.evaluate(() => (window as unknown as { told: string[] }).told.join()))
    .toContain('Nobody can hear the strings yet');
});

test('hand signs pause while playing, unless the user keeps them', async ({ meet }) => {
  await meet.open();
  await meet.loaded();
  await meet.page.evaluate(() => {
    const w = window as unknown as {
      __cloak: { cloak: { ml: { request(type: string, job: { signs?: boolean }): Promise<unknown> } } };
      asked: boolean | undefined;
    };
    const { ml } = w.__cloak.cloak;
    const real = ml.request.bind(ml);
    ml.request = (type, job, ...rest: unknown[]) => {
      if (type !== 'gesture') return (real as (...a: unknown[]) => Promise<unknown>)(type, job, ...rest);
      w.asked = job.signs;
      return Promise.resolve({
        hits: job.signs ? [{ name: 'Thumb_Up', score: 0.95 }] : [],
        hands: [],
        world: [],
        sides: [],
      });
    };
  });
  const asked = (): Promise<unknown> =>
    meet.page.evaluate(() => (window as unknown as { asked: unknown }).asked);
  await meet.settings({ gestures: { ...(await meet.gestures()), Thumb_Up: '' } });
  await meet.intent('on:strings');
  await expect.poll(asked).toBe(false);
  await meet.settings({
    gestures: { ...(await meet.gestures()), Thumb_Up: 'on:confetti' },
    effectParams: { strings: { signs: true } },
  });
  await expect.poll(asked).toBe(true);
  await expect.poll(async () => (await meet.status())?.effects).toContain('confetti');
});
