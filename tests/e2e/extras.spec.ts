import { mkdir, writeFile } from 'node:fs/promises';
import { RATE, wav } from '../snap-sample';
import { cloakCamera, expect, MIC, test, type Meet, type TestWindow } from './fixtures';

const SILENCE = 'test-results/silence.wav';
test.beforeAll(async () => {
  await mkdir('test-results', { recursive: true });
  await writeFile(SILENCE, wav(new Float32Array(RATE * 4)));
});

test.describe('the line after a snap', () => {
  test.use({ sound: SILENCE });
  /** The loudest moment of what others hear in every 100 ms. */
  const listen = (meet: Meet, ms: number): Promise<number[]> =>
    meet.page.evaluate(async (duration) => {
      const w = window as unknown as TestWindow & { ear?: AnalyserNode };
      if (!w.ear) {
        const ctx = new AudioContext();
        await ctx.resume();
        w.ear = new AnalyserNode(ctx, { fftSize: 4096 });
        ctx.createMediaStreamSource(new MediaStream(w.stream.getAudioTracks())).connect(w.ear);
      }
      const buf = new Float32Array(4096);
      const all: number[] = [];
      const start = performance.now();
      while (performance.now() - start < duration) {
        await new Promise((r) => setTimeout(r, 40));
        w.ear.getFloatTimeDomainData(buf);
        const slot = Math.floor((performance.now() - start) / 100);
        all[slot] = Math.max(all[slot] ?? 0, ...buf.map(Math.abs));
      }
      return [...all].map((v) => v ?? 0);
    }, ms);
  const HEARD = 0.01;
  const heard = (levels: number[]): number => levels.filter((v) => v > HEARD).length / 10;
  const snap = (meet: Meet, source: 'snap' | 'voice' | 'gesture' = 'snap'): Promise<void> =>
    meet.command({ type: 'intent', intent: 'snap', source });

  test('comes once for a snap that hides, never otherwise, and stops on return', async ({ meet }) => {
    await meet.settings({ snapEnabled: true, whooshEnabled: false });
    await meet.open({ audio: { deviceId: { exact: MIC } }, video: cloakCamera() });
    await meet.loaded();
    await expect
      .poll(() =>
        meet.page.evaluate(
          () =>
            (window as unknown as { __cloak: { cloak: { line: { samples: unknown } | null } } }).__cloak.cloak
              .line?.samples != null,
        ),
      )
      .toBe(true);
    await listen(meet, 300);

    let sound = listen(meet, 3500);
    await snap(meet);
    let levels = await sound;
    expect((await meet.status())?.mode).toBe('full');
    expect(heard(levels)).toBeGreaterThan(1.5);
    expect(heard(levels)).toBeLessThan(2.9);
    // Quieter than speech, which reaches about 0.3.
    expect(Math.max(...levels)).toBeLessThan(0.3);
    expect(Math.max(...levels)).toBeGreaterThan(0.04);

    sound = listen(meet, 1500);
    await snap(meet);
    expect(heard(await sound)).toBe(0);
    expect((await meet.status())?.mode).toBe('none');

    // The same command from a voice or a hand sign, and other ways to vanish.
    for (const source of ['voice', 'gesture'] as const) {
      sound = listen(meet, 1300);
      await snap(meet, source);
      expect(heard(await sound), source).toBe(0);
      await meet.intent('return');
    }
    sound = listen(meet, 1300);
    await meet.intent('vanish');
    expect(heard(await sound)).toBe(0);
    await meet.intent('return');
    await meet.page.waitForTimeout(1000);

    // Snapping back cuts it off, and the next one starts from the beginning.
    sound = listen(meet, 6200);
    await snap(meet);
    await meet.page.waitForTimeout(1100);
    await snap(meet);
    await meet.page.waitForTimeout(1100);
    await snap(meet);
    levels = await sound;
    const back = levels.slice(14, 21);
    expect(Math.max(...back)).toBeLessThan(HEARD);
    expect(heard(levels.slice(22))).toBeGreaterThan(1.5);
  });
});

test('a card can be read in the own mirrored view, and the picture sent stays as it is', async ({ meet }) => {
  await meet.open();
  await meet.loaded();
  await meet.page.evaluate(() => {
    const own = document.querySelector('video')!;
    // As Meet does: a mirrored view of a copy of the camera, and somebody else's video.
    own.srcObject = (window as unknown as TestWindow).stream.clone();
    own.style.transform = 'rotateY(180deg)';
    const other = document.createElement('video');
    other.id = 'other';
    other.srcObject = document.createElement('canvas').captureStream();
    other.style.transform = 'scaleX(-1)';
    document.body.append(other);
  });
  const scales = (): Promise<string[]> =>
    meet.page.evaluate(() => [...document.querySelectorAll('video')].map((v) => getComputedStyle(v).scale));
  await meet.intent('on:timer');
  await expect.poll(scales).toEqual(['-1 1', 'none']);
  await meet.page.waitForTimeout(700);
  await meet.page.screenshot({ path: 'test-results/own-view.png' });
  await meet.film('sent-view', 60, 1, 960);
  // Drawing needs the mirror.
  await meet.intent('on:draw');
  await expect.poll(scales).toEqual(['none', 'none']);
  await meet.intent('off:draw');
  await expect.poll(scales).toEqual(['-1 1', 'none']);
  await meet.intent('off:timer');
  await expect.poll(scales).toEqual(['none', 'none']);
});

test('"Hey Cloak", a pause and then the command', async ({ meet }) => {
  await meet.settings({ voicePrivacy: 'open' });
  await meet.fakeSpeech();
  await meet.open({ audio: { deviceId: { exact: MIC } }, video: cloakCamera() });
  await meet.loaded();
  await expect.poll(async () => (await meet.status())?.voice).toBe('listening');
  await meet.page.evaluate(() => {
    const { cloak } = (window as unknown as { __cloak: { cloak: { toast(t: string): void } } }).__cloak;
    const told: string[] = [];
    Object.assign(window, { told });
    const real = cloak.toast.bind(cloak);
    cloak.toast = (t) => {
      told.push(t);
      real(t);
    };
  });
  const told = (): Promise<string[]> =>
    meet.page.evaluate(() => (window as unknown as { told: string[] }).told);
  const mode = async (): Promise<string | undefined> => (await meet.status())?.mode;
  await meet.say(0, 'ghost', true);
  await meet.say(1, 'Hey Cloak', false);
  expect(await told()).toEqual([]);
  await meet.say(1, 'Hey Cloak', true);
  await expect.poll(told).toEqual([expect.stringContaining('Yes?')]);
  expect(await mode()).toBe('none');
  await meet.page.waitForTimeout(1500);
  await meet.say(2, 'ghost', true);
  await expect.poll(mode).toBe('ghost');
  // It listens for one command only.
  await meet.say(3, 'vanish', true);
  await meet.page.waitForTimeout(500);
  expect(await mode()).toBe('ghost');
});

test('"… return" ends one thing by voice, and switches are saved', async ({ meet }) => {
  // Before the camera: a change later restarts the recogniser, and words said meanwhile are lost.
  await meet.settings({ voicePrivacy: 'open' });
  await meet.fakeSpeech();
  await meet.open({ audio: { deviceId: { exact: MIC } }, video: cloakCamera() });
  await meet.loaded();
  await expect.poll(async () => (await meet.status())?.voice).toBe('listening');
  let i = 0;
  const say = (text: string): Promise<void> => meet.say(i++, `Cloak, ${text}`, true);
  const on = async (): Promise<string> => {
    const s = await meet.status();
    return [s?.mode, ...(s?.effects ?? [])].join(' ');
  };
  for (const [text, state] of [
    ['ghost', 'ghost'],
    ['aura', 'ghost aura'],
    ['rain', 'ghost aura rain'],
    ['aura return', 'ghost rain'],
    ['ghost return', 'none rain'],
    ['scene haunted', 'ghost fog lightning'],
    ['scene haunted return', 'none'],
  ] as const) {
    await say(text);
    await expect.poll(on, { message: text }).toBe(state);
  }
  await say('hand signs return');
  await expect.poll(() => meet.setting('gestureEnabled')).toBe(false);
  await say('hand signs');
  await expect.poll(() => meet.setting('gestureEnabled')).toBe(true);
});

test('the panel lists scenes and keywords, and deleted scenes come back', async ({ meet }) => {
  await meet.settings({ scenes: [{ name: 'mine', mode: 'none', effects: [] }] });
  const panel = await meet.panel('Scenes');
  await panel.getByRole('button', { name: 'Edit' }).click();
  const remove = (name: string) => panel.getByRole('button', { name: `Delete scene ${name}` });
  await remove('beach').click();
  await expect(remove('beach')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Undo' }).click();
  await expect(remove('beach')).toHaveCount(1);
  await remove('mine').click();
  await remove('storm').click();
  await panel.getByRole('button', { name: 'Bring back' }).click();
  await expect(remove('storm')).toHaveCount(1);
  await expect(remove('mine')).toHaveCount(0);
  await panel.screenshot({ path: 'test-results/panel-scenes.png', fullPage: true });
  await panel.getByRole('tab', { name: 'Control' }).click();
  await panel.getByText('What to say').click();
  await panel.getByPlaceholder('Find a feature').fill('aura');
  await expect(panel.getByRole('cell', { name: 'aura return' })).toBeVisible();
  await panel.locator('.keywords').screenshot({ path: 'test-results/panel-words.png' });
});
