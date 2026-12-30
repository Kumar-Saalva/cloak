import { CAMERA, MIC, cloakCamera, expect, test, type Meet, type TestWindow } from './fixtures';

/** One full loop of walk.mjpeg, so the person has crossed the whole frame. */
const LOOP = 8500;

const primary = (meet: Meet): Promise<{ state: string } | null> =>
  meet.page.evaluate(() => {
    const w = window as unknown as TestWindow & { real?: MediaStreamTrack };
    w.real ??= w.__cloak.cloak.primary?.real;
    return w.real ? { state: w.real.readyState } : null;
  });

test('offers Cloak Camera and leaves real cameras alone', async ({ meet }) => {
  const list = await meet.page.evaluate(async () =>
    (await navigator.mediaDevices.enumerateDevices()).map((d) => ({
      kind: d.kind,
      id: d.deviceId,
      ok: d instanceof MediaDeviceInfo,
    })),
  );
  expect(list).toContainEqual({ kind: 'videoinput', id: CAMERA, ok: true });
  expect(list).toContainEqual({ kind: 'audioinput', id: MIC, ok: true });

  expect(await meet.open({ video: true })).toMatchObject({ type: 'MediaStreamTrack' });
  expect(await meet.open()).toEqual({ label: 'Cloak Camera', type: 'MediaStreamTrackGenerator' });
  const facts = await meet.page.evaluate(() => {
    const t = (window as unknown as TestWindow).stream.getVideoTracks()[0]!;
    return {
      id: t.getSettings().deviceId,
      width: t.getSettings().width,
      native: [
        Function.prototype.toString.call(MediaDevices.prototype.getUserMedia).includes('[native code]'),
        MediaDevices.prototype.getUserMedia.name,
      ],
    };
  });
  expect(facts).toEqual({ id: CAMERA, width: 1280, native: [true, 'getUserMedia'] });
});

test('registers all four keyboard shortcuts', async ({ meet }) => {
  const keys = await meet.context
    .serviceWorkers()[0]!
    .evaluate(async () =>
      (await chrome.commands.getAll()).filter((c) => c.description).map((c) => c.shortcut),
    );
  expect(keys.sort()).toEqual(['Alt+C', 'Alt+N', 'Alt+V', 'Alt+X']);
});

test('transparent mode processes every camera and hides the virtual one', async ({ meet }) => {
  await meet.settings({ cameraMode: 'transparent' });
  await meet.goto();
  expect((await meet.open({ video: true })).type).toBe('MediaStreamTrackGenerator');
  const ids = await meet.page.evaluate(async () =>
    (await navigator.mediaDevices.enumerateDevices()).map((d) => d.deviceId),
  );
  expect(ids).not.toContain(CAMERA);
});

test('hides a person walking across the frame, then brings them back', async ({ meet }) => {
  await meet.open();
  await meet.capture();
  await meet.learnRoom();
  const before = await meet.residue(LOOP);
  await meet.intent('vanish');
  await meet.page.waitForTimeout(1200);
  const hidden = await meet.residue(LOOP, 'worst-invisible');
  const status = await meet.status();
  await meet.intent('ghost');
  await meet.page.waitForTimeout(1000);
  const ghost = await meet.residue(LOOP, 'ghost');
  await meet.intent('return');
  await meet.page.waitForTimeout(1000);
  const after = await meet.residue(LOOP);
  console.log('visible fraction of frame', {
    before,
    hidden,
    ghost,
    after,
    fps: status?.fps,
    ms: status?.frameMs,
  });
  expect(before.max).toBeGreaterThan(0.15);
  expect(hidden.max).toBeLessThan(0.01);
  expect(ghost.max).toBeGreaterThan(0.05);
  expect(after.max).toBeGreaterThan(0.15);
});

test('remembers the room after a reload', async ({ meet }) => {
  await meet.open();
  await meet.capture();
  await meet.page.waitForTimeout(1000); // the save is confirmed by a toast in a closed shadow root
  await meet.goto();
  await meet.open();
  await expect.poll(async () => (await meet.status())?.capture, { timeout: 30_000 }).toBe('ready');
  await meet.command({ type: 'forgetRoom' });
  await meet.goto();
  await meet.open();
  await meet.loaded();
  await meet.page.waitForTimeout(1000);
  expect((await meet.status())?.capture).toBe('learning');
});

test('stopping releases the camera, but only after every clone stops', async ({ meet }) => {
  await meet.open();
  await expect.poll(() => primary(meet)).toEqual({ state: 'live' });
  await meet.page.evaluate(() => {
    const w = window as unknown as TestWindow & { copy: MediaStream };
    w.copy = w.stream.clone();
    w.stream.getTracks().forEach((t) => t.stop());
  });
  await meet.page.waitForTimeout(700);
  expect(await primary(meet)).toEqual({ state: 'live' });
  await meet.page.evaluate(() =>
    (window as unknown as { copy: MediaStream }).copy.getTracks().forEach((t) => t.stop()),
  );
  await expect.poll(() => primary(meet), { timeout: 2000 }).toEqual({ state: 'ended' });

  // Meet restarts the camera often; nothing may accumulate.
  for (let i = 0; i < 5; i++) {
    await meet.open();
    await meet.page.waitForTimeout(300);
    await meet.page.evaluate(() =>
      (window as unknown as TestWindow).stream.getTracks().forEach((t) => t.stop()),
    );
  }
  await expect.poll(async () => (await meet.debug()).live).toBe(0);
  const d = await meet.debug();
  expect(d.framesClosed).toBe(d.framesOpened);
});

test('stays invisible when the camera is turned off and on', async ({ meet }) => {
  await meet.open();
  await meet.capture();
  await meet.learnRoom();
  await meet.intent('vanish');
  await meet.page.waitForTimeout(1000);
  await meet.page.evaluate(() =>
    (window as unknown as TestWindow).stream.getTracks().forEach((t) => t.stop()),
  );
  await meet.open();
  await meet.page.waitForFunction(() => document.querySelector('video')!.currentTime > 0.1);
  expect((await meet.residue(LOOP)).max).toBeLessThan(0.01);
});

test('fails open when the ML frame dies while visible, then recovers', async ({ meet }) => {
  await meet.open();
  await meet.capture();
  await meet.learnRoom();
  await meet.intent('on:frames');
  await meet.page.waitForTimeout(1000);
  await meet.page.evaluate(() => document.querySelector('iframe[title="Cloak"]')!.remove());
  await expect
    .poll(async () => (await meet.status())?.loaded, { timeout: 5000, intervals: [50] })
    .toBe(false);
  expect((await meet.status())?.still).toBe(false);
  await expect.poll(async () => (await meet.status())?.loaded, { timeout: 15_000 }).toBe(true);
  await meet.intent('vanish');
  await meet.page.waitForTimeout(1500);
  expect((await meet.residue(LOOP)).max).toBeLessThan(0.01);
});

test('falls back to canvas capture without insertable streams', async ({ meet }) => {
  await meet.page.evaluate(() => {
    Reflect.deleteProperty(window, 'MediaStreamTrackGenerator');
    Reflect.deleteProperty(window, 'MediaStreamTrackProcessor');
  });
  expect((await meet.open()).type).toBe('CanvasCaptureMediaStreamTrack');
  await meet.capture();
  await meet.learnRoom();
  await meet.intent('vanish');
  await meet.page.waitForTimeout(1200);
  expect((await meet.residue(LOOP)).max).toBeLessThan(0.01);
  await primary(meet);
  await meet.page.evaluate(() =>
    (window as unknown as TestWindow).stream.getTracks().forEach((t) => t.stop()),
  );
  await expect.poll(() => primary(meet), { timeout: 2000 }).toEqual({ state: 'ended' });
});

async function fakeSpeech(meet: Meet): Promise<void> {
  // No recogniser runs in test Chromium, so this stands in for the engine only.
  await meet.page.evaluate(() => {
    class FakeRecognition {
      onstart?: () => void;
      onresult?: (e: unknown) => void;
      static available = () => Promise.resolve('available');
      start(): void {
        (window as unknown as { say: unknown }).say = (
          resultIndex: number,
          transcript: string,
          isFinal: boolean,
        ) =>
          this.onresult?.({
            resultIndex,
            results: { length: resultIndex + 1, [resultIndex]: Object.assign([{ transcript }], { isFinal }) },
          });
        this.onstart?.();
      }
      abort(): void {}
    }
    Object.assign(window, { SpeechRecognition: FakeRecognition, webkitSpeechRecognition: FakeRecognition });
  });
}

test('mic passes audio, push-to-talk silences it, whoosh plays, stop releases it', async ({ meet }) => {
  // The fake microphone beeps once a second.
  await fakeSpeech(meet);
  await meet.open({ audio: { deviceId: { exact: MIC } }, video: cloakCamera() });
  await expect.poll(async () => (await meet.status())?.voice).toBe('listening');
  const level = (ms: number): Promise<number> =>
    meet.page.evaluate((d) => (window as unknown as TestWindow).level(d), ms);
  const open = await level(2500);
  await meet.command({ type: 'ptt', down: true });
  await meet.page.waitForTimeout(300);
  const held = await level(2500);
  await meet.command({ type: 'ptt', down: false });
  await meet.page.waitForTimeout(600);
  const released = await level(2500);
  expect(open).toBeGreaterThan(0.05);
  expect(held).toBeLessThan(0.001);
  expect(released).toBeGreaterThan(0.05);

  await meet.capture();
  // With the gate shut, anything heard is the whoosh.
  await meet.command({ type: 'ptt', down: true });
  await meet.page.waitForTimeout(300);
  const heard = level(1500);
  await meet.intent('vanish');
  expect(await heard).toBeGreaterThan(0.1);

  await meet.page.evaluate(() => {
    const w = window as unknown as TestWindow & { copy: MediaStream };
    w.copy = w.stream.clone();
    w.stream.getAudioTracks().forEach((t) => t.stop());
  });
  await expect.poll(async () => (await meet.status())?.micActive).toBe(true);
  await meet.page.evaluate(() =>
    (window as unknown as { copy: MediaStream }).copy.getAudioTracks().forEach((t) => t.stop()),
  );
  await expect.poll(async () => (await meet.status())?.micActive, { timeout: 3000 }).toBe(false);
});

test('Alt+V listens as long as it is held, and stops when the window is left', async ({ meet }) => {
  await fakeSpeech(meet);
  await meet.open({ audio: { deviceId: { exact: MIC } }, video: cloakCamera() });
  await expect.poll(async () => (await meet.status())?.voice).toBe('listening');
  const listening = async (): Promise<boolean | undefined> => (await meet.status())?.ptt;
  const { keyboard } = meet.page;
  await keyboard.down('Alt');
  await keyboard.down('KeyV');
  await expect.poll(listening).toBe(true);
  // It used to end after 8 seconds.
  await meet.page.waitForTimeout(9000);
  expect(await listening()).toBe(true);
  await keyboard.up('KeyV');
  await expect.poll(listening, { timeout: 1000 }).toBe(false);
  // The release of Alt is lost, but the mouse tells.
  await meet.page.waitForTimeout(500);
  await keyboard.down('KeyV');
  await expect.poll(listening).toBe(true);
  await meet.page.evaluate(() => window.dispatchEvent(new PointerEvent('pointermove')));
  await expect.poll(listening, { timeout: 1000 }).toBe(false);
  await keyboard.up('KeyV');
  await keyboard.up('Alt');
});

test('push-to-talk voice commands work, and speech outside it is ignored', async ({ meet }) => {
  await fakeSpeech(meet);
  // Like the real API, updates to one utterance share an index and a new utterance gets the next.
  const say = (index: number, text: string, final: boolean): Promise<void> =>
    meet.page.evaluate(
      ([i, t, f]) => (window as unknown as { say(i: number, t: string, f: boolean): void }).say(i, t, f),
      [index, text, final] as const,
    );
  await meet.open();
  await expect.poll(async () => (await meet.status())?.voice).toBe('listening');
  await meet.capture();
  await say(0, 'cloak vanish', true);
  await meet.page.waitForTimeout(700);
  expect((await meet.status())?.mode).toBe('none');

  await say(1, 'so as I was saying', false);
  await meet.page.waitForTimeout(1200);
  await meet.command({ type: 'ptt', down: true });
  await meet.page.waitForTimeout(100);
  await say(1, 'so as I was saying vanish', false);
  await expect.poll(async () => (await meet.status())?.mode).toBe('full');
  await meet.command({ type: 'ptt', down: false });
  await say(2, 'come back', true);
  await expect.poll(async () => (await meet.status())?.mode).toBe('none');
});

test.describe('hard motion', () => {
  test.use({ footage: 'motion.mjpeg' });
  test('hides fast, blurred, close-up movement while the brightness drifts', async ({ meet }) => {
    await meet.open();
    await meet.capture();
    await meet.learnRoom();
    await meet.intent('vanish');
    await meet.page.waitForTimeout(1200);
    const hidden = await meet.residue(2 * LOOP, 'worst-motion');
    console.log('hard motion', hidden, 'fps', (await meet.status())?.fps);
    expect(hidden.max).toBeLessThan(0.02);
  });
});

test.describe('gesture', () => {
  test.use({ footage: 'victory.mjpeg' });
  test('holding a victory sign toggles invisibility', async ({ meet }) => {
    await meet.open();
    await meet.capture();
    await expect.poll(async () => (await meet.status())?.mode, { timeout: 12_000 }).toBe('full');
    await expect.poll(async () => (await meet.status())?.mode, { timeout: 12_000 }).toBe('none');
  });
});

test('nothing leaves the computer, even after MediaPipe tries to report usage', async ({ meet }) => {
  const outside: string[] = [];
  const blocked: string[] = [];
  meet.context.on('request', (r) => {
    if (!/^(chrome-extension:|blob:|data:|https:\/\/meet\.google\.com\/)/.test(r.url()))
      outside.push(r.url());
  });
  meet.page.on('console', (m) => {
    if (m.text().includes('odml.pa.googleapis.com')) blocked.push(m.text());
  });
  await meet.open();
  await meet.capture();
  await meet.learnRoom();
  await meet.intent('vanish');
  // Its logger flushes once a minute.
  await meet.page.waitForTimeout(58_000);
  console.log('blocked telemetry attempts:', blocked.length);
  expect(outside).toEqual([]);
});
