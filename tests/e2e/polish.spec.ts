import AxeBuilder from '@axe-core/playwright';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { BOARD } from '../../src/audio/sounds';
import { CAMERA, cloakCamera, expect, MIC, test, type Meet, type TestWindow } from './fixtures';
import { RATE, wav } from '../snap-sample';

const TONE = 'test-results/tone.wav';
const SILENCE = 'test-results/quiet.wav';
test.beforeAll(async () => {
  await mkdir('test-results', { recursive: true });
  // 220 Hz with overtones, in whole beats, so that it goes on without a seam.
  await writeFile(
    TONE,
    wav(
      Float32Array.from({ length: RATE * 2 }, (_, i) => {
        const p = (2 * Math.PI * 220 * i) / RATE;
        return 0.25 * Math.sin(p) + 0.12 * Math.sin(2 * p) + 0.06 * Math.sin(3 * p);
      }),
    ),
  );
  await writeFile(SILENCE, wav(new Float32Array(RATE * 4)));
});
const wait = (meet: Meet, ms: number): Promise<void> => meet.page.waitForTimeout(ms);
const plainMic = {
  deviceId: { exact: MIC },
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
};
const media = { video: cloakCamera(), audio: plainMic };
const level = (meet: Meet, ms: number): Promise<number> =>
  meet.page.evaluate((t) => (window as unknown as TestWindow).level(t), ms);

/** What others hear: loudness in dB near each of some pitches. */
const pitches = (meet: Meet, wanted: number[]): Promise<number[]> =>
  meet.page.evaluate(async (list) => {
    const w = window as unknown as TestWindow & { ear?: { ctx: AudioContext; node: AnalyserNode } };
    if (!w.ear) {
      const ctx = new AudioContext();
      await ctx.resume();
      const node = new AnalyserNode(ctx, { fftSize: 16384, smoothingTimeConstant: 0 });
      ctx.createMediaStreamSource(new MediaStream(w.stream.getAudioTracks())).connect(node);
      w.ear = { ctx, node };
    }
    const { ctx, node } = w.ear;
    await new Promise((r) => setTimeout(r, 900));
    const bins = new Float32Array(node.frequencyBinCount);
    node.getFloatFrequencyData(bins);
    return list.map((hz) => {
      const at = (hz * node.fftSize) / ctx.sampleRate;
      return Math.max(...bins.slice(Math.floor(at * 0.98), Math.ceil(at * 1.02) + 1));
    });
  }, wanted);

test.describe('voice changer', () => {
  test.use({ sound: TONE });
  test('others hear each voice, and the own one again after it', async ({ meet }) => {
    const errors: string[] = [];
    meet.page.on('pageerror', (e) => errors.push(String(e)));
    await meet.page.evaluate((c) => (window as unknown as TestWindow).open(c), media);
    const own = await pitches(meet, [220, 330]);
    expect(own[0]! - own[1]!).toBeGreaterThan(25);

    // Meet's content rules must let the pitch changer in.
    await meet.intent('voice:chipmunk');
    await expect.poll(async () => (await meet.status())?.voiceFx).toBe('chipmunk');
    const up = await pitches(meet, [220 * 2 ** (7 / 12), 220]);
    expect(up[0]! - up[1]!).toBeGreaterThan(20);
    expect(Math.abs(up[0]! - own[0]!)).toBeLessThan(5);

    await meet.settings({ voices: { chipmunk: { amount: 12 } } });
    const octave = await pitches(meet, [440, 330]);
    expect(octave[0]! - octave[1]!).toBeGreaterThan(20);

    await meet.intent('voice:deep');
    const down = await pitches(meet, [220 / 2 ** (5 / 12), 220]);
    expect(down[0]! - down[1]!).toBeGreaterThan(20);

    // The hum of the robot puts new tones 55 Hz to both sides of the voice.
    await meet.intent('voice:robot');
    const robot = await pitches(meet, [165, 275, 220]);
    expect(Math.min(robot[0]!, robot[1]!)).toBeGreaterThan(own[0]! - 30);

    for (const voice of ['echo', 'hall', 'radio'] as const) {
      await meet.intent(`voice:${voice}`);
      await wait(meet, 500);
      const heard = await level(meet, 400);
      expect(heard, voice).toBeGreaterThan(0.05);
      expect(heard, voice).toBeLessThanOrEqual(1);
    }
    await meet.intent('voice:none');
    const back = await pitches(meet, [220, 330, 165]);
    expect(Math.abs(back[0]! - own[0]!)).toBeLessThan(2);
    expect(back[0]! - Math.max(back[1]!, back[2]!)).toBeGreaterThan(25);
    expect((await meet.status())?.voiceFx).toBe('none');
    expect(errors).toEqual([]);
  });

  test('the user hears a voice before others do', async ({ meet }) => {
    await meet.page.evaluate((c) => (window as unknown as TestWindow).open(c), media);
    // What is played to the user, whom nobody can hear here.
    await meet.page.evaluate(() => {
      const w = window as unknown as { played: AudioBuffer[] };
      w.played = [];
      const { start } = AudioBufferSourceNode.prototype;
      AudioBufferSourceNode.prototype.start = function (...a: [number?, number?, number?]) {
        if (this.buffer) w.played.push(this.buffer);
        start.apply(this, a);
      };
    });
    const own = await level(meet, 400);
    expect(own).toBeGreaterThan(0.05);
    const panel = await meet.panel('Sound');
    await panel.getByText('Hear yourself first').click();
    await panel
      .locator('details', { hasText: 'Hear yourself first' })
      .locator('select')
      .selectOption('chipmunk');
    const step = async (): Promise<string | null | undefined> => (await meet.status())?.trying;
    await panel.getByRole('button', { name: 'Hear yourself' }).click();
    await expect.poll(step, { intervals: [50] }).toBe('record');
    await expect(panel.getByText('Speak now')).toBeVisible();
    await meet.page.bringToFront();
    await wait(meet, 300);
    await level(meet, 100);
    expect(await level(meet, 1500)).toBeLessThan(0.003);
    await expect.poll(step, { timeout: 8000, intervals: [50] }).toBe('play');
    // Not even from the user's loudspeakers.
    expect(await level(meet, 1500)).toBeLessThan(0.003);
    const [seconds, up, plain] = await meet.page.evaluate(() => {
      const buffer = (window as unknown as { played: AudioBuffer[] }).played.at(-1)!;
      const x = buffer.getChannelData(0).subarray(buffer.sampleRate, buffer.sampleRate * 3);
      const loud = (hz: number): number => {
        let [re, im] = [0, 0];
        x.forEach((v, i) => {
          const a = (2 * Math.PI * hz * i) / buffer.sampleRate;
          re += v * Math.cos(a);
          im += v * Math.sin(a);
        });
        return Math.hypot(re, im) / x.length;
      };
      const most = (hz: number): number => Math.max(...[-4, -2, 0, 2, 4].map((d) => loud(hz + d)));
      return [buffer.duration, most(220 * 2 ** (7 / 12)), most(220)] as const;
    });
    console.log({ seconds, up, plain });
    expect(seconds).toBeGreaterThan(3.5);
    expect(up).toBeGreaterThan(plain * 5);
    await expect.poll(step, { timeout: 8000 }).toBeNull();
    await level(meet, 100);
    expect(await level(meet, 500)).toBeGreaterThan(own * 0.7);
    expect((await meet.status())?.voiceFx).toBe('none');
    // Stopped halfway, others hear the user again at once.
    await panel.getByRole('button', { name: 'Hear yourself' }).click();
    await expect.poll(step, { intervals: [50] }).toBe('record');
    await panel.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect.poll(step, { timeout: 1000, intervals: [50] }).toBeNull();
    await meet.page.bringToFront();
    await level(meet, 200);
    expect(await level(meet, 400)).toBeGreaterThan(own * 0.7);
  });

  test('push-to-talk silences a changed voice too, and "normal" ends it', async ({ meet }) => {
    await meet.page.evaluate((c) => (window as unknown as TestWindow).open(c), media);
    await meet.fakeSpeech();
    await meet.intent('voice:hall');
    await wait(meet, 600);
    expect(await level(meet, 400)).toBeGreaterThan(0.05);
    await meet.page.evaluate(() => {
      const c = (window as unknown as { __cloak: { cloak: { mic: Set<{ setMuted(m: boolean): void }> } } })
        .__cloak.cloak;
      for (const m of c.mic) m.setMuted(true);
    });
    // The hall itself still rings for a moment.
    await wait(meet, 2300);
    expect(await level(meet, 400)).toBeLessThan(0.003);
    await meet.intent('normal');
    await expect.poll(async () => (await meet.status())?.voiceFx).toBe('none');
  });
});

test.describe('soundboard', () => {
  test.use({ sound: SILENCE });
  test('every button is heard by others, stops, and needs Cloak Mic', async ({ meet }) => {
    await meet.page.evaluate((c) => (window as unknown as TestWindow).open(c), media);
    expect(await level(meet, 300)).toBeLessThan(0.002);
    for (const { id } of BOARD) {
      // Long enough for the loudest part when the computer is busy.
      const heard = level(meet, 1300);
      await meet.intent(`sound:${id}`);
      expect(await heard, id).toBeGreaterThan(0.08);
      await meet.intent('sound:stop');
      await wait(meet, 150);
      expect(await level(meet, 120), id).toBeLessThan(0.002);
    }
    // The user's own sound, added in the panel.
    const panel = await meet.panel('Sound');
    await panel
      .getByLabel('Add my own sound')
      .setInputFiles({ name: 'bruh_moment.wav', mimeType: 'audio/wav', buffer: await readFile(TONE) });
    const button = panel.getByRole('button', { name: 'bruh moment', exact: true });
    await expect(button).toBeEnabled();
    await panel.screenshot({ path: 'test-results/panel-sound.png', fullPage: true });
    const heard = level(meet, 1500);
    await button.click();
    expect(await heard).toBeGreaterThan(0.05);

    // Another sound for a transition, and none.
    await meet.intent('sound:stop');
    await meet.settings({ transitionSounds: { fade: 'none' } });
    await wait(meet, 200);
    const silent = level(meet, 900);
    await meet.intent('vanish');
    expect(await silent).toBeLessThan(0.002);
    await meet.settings({ transitionSounds: { fade: 'explosion' } });
    await wait(meet, 200);
    const loud = level(meet, 900);
    await meet.intent('return');
    expect(await loud).toBeGreaterThan(0.08);
  });
});

test.describe('captions', () => {
  test.use({ footage: 'present.mjpeg', sound: SILENCE });
  // At the top nobody moves in the footage, so every change there is a caption.
  const TOP = [0.05, 0.02, 0.95, 0.17];
  const top = { effectParams: { captions: { place: 'top' } } };
  const both = { video: cloakCamera(), audio: { deviceId: { exact: MIC } } };

  test('show what the user says, and nothing while they are muted', async ({ meet }) => {
    await meet.fakeSpeech();
    await meet.open(both);
    await meet.loaded();
    const shown = (): Promise<number> => meet.changed(TOP);
    await meet.settings(top);
    await meet.intent('on:captions');
    await expect.poll(async () => (await meet.status())?.captions).toBe('on');
    await wait(meet, 500);
    expect(await shown()).toBeLessThan(0.005);
    await meet.say(0, 'hello everyone can you see', false);
    await expect.poll(shown, { timeout: 5000 }).toBeGreaterThan(0.03);
    await meet.say(0, 'hello everyone can you see my captions', true);
    await wait(meet, 500);
    await meet.film('captions', 60, 1, 960);
    // They go away after a pause.
    await expect.poll(shown, { timeout: 7000 }).toBeLessThan(0.005);

    // Muted: the track is off.
    const track = (on: boolean): Promise<void> =>
      meet.page.evaluate((v) => {
        (window as unknown as TestWindow).stream.getAudioTracks()[0]!.enabled = v;
      }, on);
    await meet.say(1, 'this one is still seen', false);
    await expect.poll(shown, { timeout: 5000 }).toBeGreaterThan(0.03);
    await track(false);
    await expect.poll(shown, { timeout: 2000 }).toBeLessThan(0.005);
    await meet.say(1, 'this one is still seen but a secret is not', false);
    await wait(meet, 900);
    expect(await shown()).toBeLessThan(0.005);
    expect((await meet.status())?.captions).toBe('muted');
    await track(true);

    // Muted: only Meet's button says so. The camera's button has the same mark.
    await meet.page.evaluate(() => {
      for (const label of ['Mikrofon einschalten', 'Kamera ausschalten']) {
        const b = document.createElement('button');
        b.dataset.isMuted = String(label.startsWith('Mik'));
        b.setAttribute('aria-label', label);
        document.body.append(b);
      }
    });
    await expect.poll(async () => (await meet.status())?.captions).toBe('muted');
    await meet.say(2, 'another secret', true);
    await wait(meet, 900);
    expect(await shown()).toBeLessThan(0.005);
    await meet.page.evaluate(() => (document.querySelector('button')!.dataset.isMuted = 'false'));
    await expect.poll(async () => (await meet.status())?.captions).toBe('on');
    await wait(meet, 500);
    expect(await shown()).toBeLessThan(0.005);
    await meet.say(3, 'back again', true);
    await expect.poll(shown, { timeout: 5000 }).toBeGreaterThan(0.01);
  });

  test('without Cloak Mic they wait for proof that others hear the user', async ({ meet }) => {
    await meet.fakeSpeech();
    await meet.open();
    await meet.loaded();
    await meet.settings(top);
    await meet.intent('on:captions');
    await expect.poll(async () => (await meet.status())?.captions).toBe('unknown');
    await meet.say(0, 'nobody can hear this', true);
    await wait(meet, 900);
    expect(await meet.changed(TOP)).toBeLessThan(0.005);
  });

  test('translate on this computer when Chrome can', async ({ meet }) => {
    await meet.fakeSpeech();
    await meet.page.evaluate(() => {
      const asked: string[] = [];
      Object.assign(window, {
        asked,
        Translator: {
          availability: () => Promise.resolve('available'),
          create: (o: object) =>
            Promise.resolve({
              destroy: () => undefined,
              translate: (t: string) => (
                asked.push(`${JSON.stringify(o)} ${t}`),
                Promise.resolve('नमस्ते दोस्तों')
              ),
            }),
        },
      });
    });
    await meet.open(both);
    await meet.loaded();
    await meet.settings({ effectParams: { captions: { translate: 'hi', look: 'bold' } } });
    await meet.intent('on:captions');
    await wait(meet, 700);
    await meet.say(0, 'hello friends', true);
    await expect
      .poll(() => meet.page.evaluate(() => (window as unknown as { asked: string[] }).asked))
      .toEqual(['{"sourceLanguage":"en","targetLanguage":"hi"} hello friends']);
    // Just around the words, so that the person's own movement counts for little.
    const words = (): Promise<number> => meet.changed([0.4, 0.88, 0.62, 0.95]);
    await expect.poll(words, { timeout: 3000 }).toBeGreaterThan(0.12);
    await meet.film('captions-hindi', 60, 1, 960);
    await expect.poll(words, { timeout: 7000 }).toBeLessThan(0.06);
  });
});

test('first steps lead from nothing to vanishing', async ({ meet }) => {
  await meet.fakeSpeech();
  const panel = await meet.panel(null);
  const next = panel.getByRole('button', { name: /^Next/ });
  await expect(panel.getByRole('heading', { name: 'How Cloak works' })).toBeVisible();
  await expect(panel.getByRole('tab')).toHaveCount(0);
  await panel.screenshot({ path: 'test-results/panel-welcome.png' });
  await next.click();
  await expect(panel.getByText('Waiting for Cloak Camera…')).toBeVisible();
  await expect(next).toHaveText('Next, do this later');
  await meet.open({ video: cloakCamera(), audio: { deviceId: { exact: MIC } } });
  await expect(panel.getByText('Cloak Camera is on')).toBeVisible();
  await expect(panel.getByText('Cloak Mic is on')).toBeVisible();
  await next.click();
  await expect(panel.getByRole('heading', { name: 'Photograph the empty room' })).toBeFocused();
  await meet.loaded();
  await panel.getByRole('button', { name: 'Capture room' }).click();
  await expect(panel.getByText('The room is saved')).toBeVisible({ timeout: 25_000 });
  await next.click();
  await expect(panel.getByText('Ready', { exact: true })).toBeVisible();
  await next.click();
  await next.click();
  await panel.getByRole('button', { name: 'Vanish' }).click();
  await expect(panel.getByText('It works')).toBeVisible();
  await panel.getByRole('button', { name: 'Finish' }).click();
  await expect(panel.getByRole('tab')).toHaveCount(7);
  await panel.reload();
  await expect(panel.getByRole('tab')).toHaveCount(7);
});

test('effects are found by typing, and favourites stay on top', async ({ meet }) => {
  await meet.open();
  await meet.loaded();
  const panel = await meet.panel('Effects');
  const search = panel.getByRole('searchbox', { name: 'Search effects' });
  await search.fill('rain');
  await panel.getByRole('button', { name: 'Rain', exact: true }).click();
  await expect.poll(async () => (await meet.status())?.effects).toEqual(['rain']);
  await expect(panel.getByRole('button', { name: 'Aura', exact: true })).toHaveCount(0);
  await search.fill('nothing like this');
  await expect(panel.getByText('Nothing fits')).toBeVisible();
  await search.fill('');
  await panel.getByRole('button', { name: 'Choose' }).click();
  await panel.getByRole('button', { name: 'Glasses as a favourite', exact: true }).first().click();
  await search.fill('snow');
  await panel.getByRole('button', { name: 'Snow as a favourite' }).click();
  await expect.poll(() => meet.setting('favourites')).toEqual(['glasses', 'snow']);
  await search.fill('');
  await panel.getByRole('button', { name: 'Done' }).click();
  const snow = panel.getByRole('button', { name: 'Snow', exact: true });
  await snow.click();
  await expect(snow).toHaveAttribute('aria-pressed', 'true');
  await panel.screenshot({ path: 'test-results/panel-favourites.png' });
  await panel.getByRole('button', { name: 'Choose' }).click();
  await panel.getByRole('button', { name: 'Snow as a favourite' }).click();
  await expect.poll(() => meet.setting('favourites')).toEqual(['glasses']);
});

test('the cloth settings show only with Magic cloth', async ({ meet }) => {
  await meet.open();
  await meet.capture();
  const panel = await meet.panel();
  const scan = panel.getByRole('button', { name: 'Scan my cloth' });
  await expect(panel.getByRole('button', { name: 'Vanish', exact: true }).first()).toBeEnabled();
  await expect(scan).toHaveCount(0);
  await panel.getByRole('button', { name: 'Magic cloth' }).click();
  await expect(scan).toBeVisible();
  await panel.screenshot({ path: 'test-results/panel-cloth.png', fullPage: true });
  // It ends the mode, but the instructions must stay.
  await scan.click();
  await expect.poll(async () => (await meet.status())?.mode).toBe('none');
  await expect(scan).toBeVisible();
  await meet.intent('ghost');
  await expect(scan).toHaveCount(0);
});

test('settings move to another computer as a file', async ({ meet }) => {
  await meet.settings({ transition: 'dust', cameraId: CAMERA, voices: { deep: { amount: 9 } } });
  const panel = await meet.panel('More');
  const download = panel.waitForEvent('download');
  await panel.getByRole('button', { name: 'Export settings' }).click();
  const file = await (await download).path();
  expect(await readFile(file, 'utf8')).not.toContain(CAMERA);
  await meet.settings({ transition: 'fade', voices: {} });
  const input = panel.getByLabel('Import settings (.json)');
  await input.setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('oops') });
  await expect(panel.getByText('That file is not readable')).toBeVisible();
  expect(await meet.setting('transition')).toBe('fade');
  await input.setInputFiles(file);
  await expect(panel.getByText('Imported 2 settings.')).toBeVisible();
  await expect.poll(() => meet.setting('transition')).toBe('dust');
  expect(await meet.setting('voices')).toEqual({ deep: { amount: 9 } });
  expect(await meet.setting('cameraId')).toBe(CAMERA);
});

test('the panel works with the keyboard and for screen readers', async ({ meet }) => {
  await meet.open({ video: cloakCamera(), audio: { deviceId: { exact: MIC } } });
  await meet.loaded();
  await meet.intent('on:avatar');
  await meet.intent('on:captions');
  await meet.intent('voice:deep');
  const panel = await meet.panel();
  const names = ['Vanish', 'Scenes', 'Effects', 'Sound', 'Memes', 'Control', 'More'];
  await panel.getByRole('tab', { name: 'Vanish' }).focus();
  for (const [i, name] of names.entries()) {
    if (i) await panel.keyboard.press('ArrowRight');
    const tab = panel.getByRole('tab', { name });
    await expect(tab).toBeFocused();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    // Everything that is folded counts too.
    await panel.evaluate(() => document.querySelectorAll('details').forEach((d) => (d.open = true)));
    await panel.screenshot({ path: `test-results/tab-${name}.png`, fullPage: true });
    const { violations } = await new AxeBuilder({ page: panel }).analyze();
    expect(
      violations.map((v) => `${name}: ${v.id} ${v.nodes.map((n) => n.html.slice(0, 90)).join(' | ')}`),
    ).toEqual([]);
    expect(await panel.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name).toBe(true);
  }
  await panel.keyboard.press('ArrowRight');
  await expect(panel.getByRole('tab', { name: 'Vanish' })).toBeFocused();
  // A narrow side panel.
  await panel.setViewportSize({ width: 320, height: 700 });
  for (const name of names) {
    await panel.getByRole('tab', { name }).click();
    expect(
      await panel.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `${name}, narrow`,
    ).toBe(true);
  }
});

test('an avatar is chosen by its picture or its name', async ({ meet }) => {
  await meet.open();
  await meet.capture();
  await meet.intent('avatar:robot');
  await expect.poll(async () => (await meet.status())?.effects).toEqual(['avatar']);
  const who = () =>
    meet.page.evaluate(
      () =>
        (window as unknown as { __cloak: { cloak: { effects: { params: { who?: string } }[] } } }).__cloak
          .cloak.effects[0]?.params.who,
    );
  expect(await who()).toBe('robot');
  const panel = await meet.panel('Effects');
  await panel.getByRole('radio', { name: 'Penguin' }).check();
  // The panel wins over what the voice had chosen.
  await expect.poll(who).toBe('penguin');
});
