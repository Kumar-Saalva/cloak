import { cloakCamera, expect, MIC, test, type Meet, type TestWindow } from './fixtures';

/** Turns the camera off and on, as Meet does. */
const reopen = async (meet: Meet): Promise<void> => {
  await meet.page.evaluate(() =>
    (window as unknown as TestWindow).stream.getTracks().forEach((t) => t.stop()),
  );
  await expect.poll(async () => (await meet.status())?.cameraActive).toBe(false);
  await meet.open();
  await expect.poll(async () => (await meet.status())?.cameraActive).toBe(true);
};
/** Parts of Cloak that no other test reaches into. */
interface Inside {
  __cloak: {
    cloak: {
      primary: {
        compositor: { readRoom(w: number, h: number): { rgba: Uint8Array } } | null;
        real: MediaStreamTrack;
      };
      ml: { request(type: string, ...rest: unknown[]): Promise<unknown> };
      line: { samples: unknown } | null;
      snap: { mic: { track: MediaStreamTrack | null } };
    };
  };
}

test('the learned room survives another picture size', async ({ meet }) => {
  await meet.open();
  await meet.loaded();
  const known = (): Promise<number> =>
    meet.page.evaluate(() => {
      const room = (window as unknown as Inside).__cloak.cloak.primary.compositor?.readRoom(160, 90);
      if (!room) return 0;
      let n = 0;
      for (let i = 3; i < room.rgba.length; i += 4) if (room.rgba[i]! > 100) n++;
      return n / (160 * 90);
    });
  await expect.poll(known, { timeout: 25_000 }).toBeGreaterThan(0.97);
  const least = await meet.page.evaluate(async () => {
    const w = window as unknown as TestWindow & Inside;
    await w.stream.getVideoTracks()[0]!.applyConstraints({ width: 640, height: 360 });
    await new Promise((r) => setTimeout(r, 600));
    return w.__cloak.cloak.primary.real.getSettings().width;
  });
  expect(least).toBe(640);
  expect(await known()).toBeGreaterThan(0.95);
});

test('a countdown goes on while the camera is off, and videos stop with it', async ({ meet }) => {
  await meet.page.evaluate(() => {
    const w = window as unknown as { texts: string[]; videos: HTMLVideoElement[]; clip: Blob };
    [w.texts, w.videos] = [[], []];
    const make = document.createElement.bind(document);
    document.createElement = (tag: string) => {
      const e = make(tag);
      if (tag === 'video') w.videos.push(e as HTMLVideoElement);
      return e;
    };
  });
  await meet.open();
  await meet.loaded();
  await meet.page.evaluate(async () => {
    const w = window as unknown as Inside & { texts: string[]; clip: Blob };
    const c = new OffscreenCanvas(64, 36);
    const g = c.getContext('2d')!;
    const { ml } = w.__cloak.cloak;
    // A short video of its own, so that the test needs no file.
    const canvas = Object.assign(document.createElement('canvas'), { width: 64, height: 36 });
    const h = canvas.getContext('2d')!;
    const rec = new MediaRecorder(canvas.captureStream(30), { mimeType: 'video/webm' });
    const parts: Blob[] = [];
    rec.ondataavailable = (e) => parts.push(e.data);
    rec.start();
    for (let i = 0; i < 30; i++) {
      h.fillStyle = `hsl(${i * 12} 80% 50%)`;
      h.fillRect(0, 0, 64, 36);
      await new Promise((r) => setTimeout(r, 30));
    }
    await new Promise((r) => {
      rec.onstop = r;
      rec.stop();
    });
    w.clip = new Blob(parts, { type: 'video/webm' });
    g.clearRect(0, 0, 1, 1);
    const real = ml.request.bind(ml);
    ml.request = (type, ...rest) => {
      const { request } = (rest[0] ?? {}) as { request?: { kind: string; text?: string } };
      if (type === 'picture' && request?.kind === 'image')
        return Promise.resolve({ kind: 'video', file: w.clip });
      if (type === 'picture' && request?.kind === 'text') w.texts.push(request.text ?? '');
      return real(type, ...rest);
    };
  });
  await meet.settings({ backdropId: 'clip' });
  await meet.intent('on:image');
  await meet.intent('on:timer');
  const start = Date.now();
  await meet.page.waitForTimeout(3000);
  for (let i = 0; i < 4; i++) {
    await reopen(meet);
    await meet.page.waitForTimeout(1500);
  }
  const shown = await meet.page.evaluate(() => (window as unknown as { texts: string[] }).texts.at(-1)!);
  const [m = 0, s = 0] = shown.split(':').map(Number);
  const passed = (Date.now() - start) / 1000;
  console.log('countdown', shown, 'after', passed.toFixed(1), 's');
  expect(Math.abs(300 - passed - (m * 60 + s))).toBeLessThan(2);
  const playing = await meet.page.evaluate(
    () =>
      (window as unknown as { videos: HTMLVideoElement[] }).videos.filter(
        (v) => !v.paused && v.currentSrc.startsWith('blob:'),
      ).length,
  );
  expect(playing).toBe(1);
});

/** How much of the window, in points of a grid, belongs to Cloak's bar and messages. */
const bar = (meet: Meet): Promise<number> =>
  meet.page.evaluate(() => {
    let n = 0;
    for (let y = 2; y < innerHeight; y += 6)
      for (let x = 2; x < innerWidth; x += 6)
        if (document.elementFromPoint(x, y)?.localName === 'cloak-ui') n++;
    return n;
  });

test('nothing of Cloak is on the page while the screen is shared', async ({ meet }) => {
  // Messages and the countdown let clicks through, so they are looked for in a picture of the page.
  await meet.page.evaluate(() => (document.querySelector('video')!.style.visibility = 'hidden'));
  const clear = await meet.page.screenshot();
  const isClear = async (): Promise<boolean> => (await meet.page.screenshot()).equals(clear);
  await meet.open();
  await expect.poll(() => bar(meet)).toBeGreaterThan(100);
  const share = async (): Promise<void> => {
    await meet.page.evaluate(() => {
      const w = window as unknown as { shown?: MediaStream };
      delete w.shown;
      addEventListener(
        'click',
        () => void navigator.mediaDevices.getDisplayMedia({ video: true }).then((s) => (w.shown = s)),
        { once: true },
      );
    });
    await meet.page.mouse.click(600, 500);
    await meet.page.waitForFunction(() => 'shown' in window);
  };
  const busy = (): Promise<void> =>
    meet.page.evaluate(() => {
      const { cloak } = (
        window as unknown as {
          __cloak: { cloak: { toast(t: string, l: string): void; send(m: object): void } };
        }
      ).__cloak;
      cloak.toast('A message', 'warn');
      cloak.send({ type: 'countdown', text: '3' });
    });
  await busy();
  await expect.poll(isClear).toBe(false);

  await share();
  expect((await meet.status())?.sharing).toBe(true);
  await expect.poll(() => bar(meet)).toBe(0);
  await busy();
  await meet.page.waitForTimeout(300);
  expect(await isClear()).toBe(true);
  const panel = await meet.panel();
  await expect(panel.getByText('hidden in Meet while you share')).toBeVisible();
  await panel.close();
  // Meet keeps a copy and stops the first one.
  await meet.page.evaluate(() => {
    const w = window as unknown as { shown: MediaStream; copy: MediaStream };
    w.copy = w.shown.clone();
    w.shown.getTracks().forEach((t) => t.stop());
  });
  await meet.page.waitForTimeout(300);
  expect(await bar(meet)).toBe(0);
  await meet.page.evaluate(() =>
    (window as unknown as { copy: MediaStream }).copy.getTracks().forEach((t) => t.stop()),
  );
  await expect.poll(() => bar(meet)).toBeGreaterThan(100);

  // Turned down in Chrome's own window, or ended with Chrome's own button.
  await meet.page.evaluate(() => navigator.mediaDevices.getDisplayMedia({ video: false }).catch(() => 0));
  await expect.poll(() => bar(meet)).toBeGreaterThan(100);
  await share();
  await expect.poll(() => bar(meet)).toBe(0);
  await meet.page.evaluate(() =>
    (window as unknown as { shown: MediaStream }).shown
      .getVideoTracks()[0]!
      .dispatchEvent(new Event('ended')),
  );
  await expect.poll(() => bar(meet)).toBeGreaterThan(100);
  expect(await meet.page.evaluate(() => navigator.mediaDevices.getDisplayMedia.toString())).toContain(
    '[native code]',
  );
});

test('the bar stays in a smaller window and in front of a full screen', async ({ meet }) => {
  await meet.settings({ pillPos: { x: 1080, y: 640 } });
  await meet.open();
  await expect.poll(() => bar(meet)).toBeGreaterThan(100);
  const before = await bar(meet);
  await meet.page.setViewportSize({ width: 800, height: 520 });
  await expect.poll(() => bar(meet)).toBeGreaterThan(before * 0.8);
  await meet.page.setViewportSize({ width: 1280, height: 720 });
  await expect.poll(() => bar(meet)).toBeGreaterThan(before * 0.8);
  await meet.page.evaluate(() => {
    const v = document.querySelector('video')!;
    const box = document.createElement('main');
    v.replaceWith(box);
    box.append(v);
    addEventListener('click', () => void box.requestFullscreen(), { once: true });
  });
  await meet.page.mouse.click(300, 300);
  await expect.poll(() => meet.page.evaluate(() => document.fullscreenElement?.localName)).toBe('main');
  await expect.poll(() => bar(meet)).toBeGreaterThan(before * 0.8);
  await meet.page.evaluate(() => document.exitFullscreen());
  await expect.poll(() => meet.page.evaluate(() => document.fullscreenElement)).toBeNull();
  await expect.poll(() => bar(meet)).toBeGreaterThan(before * 0.8);
});

test('scenes keep somebody hidden, and give back the mode they changed', async ({ meet }) => {
  const mode = async () => (await meet.status())?.mode;
  await meet.open();
  await meet.capture();
  await meet.intent('vanish');
  await meet.intent('scene:beach');
  await expect.poll(async () => (await meet.status())?.effects).toEqual(['beach']);
  expect(await mode()).toBe('full');
  await meet.intent('scene:haunted');
  await expect.poll(mode).toBe('ghost');
  await meet.intent('scene:storm');
  await expect.poll(mode).toBe('full');
  await meet.intent('scene:haunted');
  await meet.intent('end:haunted');
  await expect.poll(mode).toBe('full');
  await meet.intent('return');
  await meet.intent('scene:storm');
  await expect.poll(mode).toBe('none');
});

test('a recogniser that dies comes back', async ({ meet }) => {
  await meet.open();
  await meet.loaded();
  await meet.page.evaluate(() => {
    const w = window as unknown as Inside & { answers: number };
    const { ml } = w.__cloak.cloak;
    const real = ml.request.bind(ml);
    w.answers = 0;
    ml.request = async (type, ...rest) => {
      const r = await real(type, ...rest);
      if (type === 'gesture') w.answers++;
      return r;
    };
  });
  const answers = (): Promise<number> =>
    meet.page.evaluate(() => (window as unknown as { answers: number }).answers);
  await expect.poll(answers).toBeGreaterThan(2);
  const worker = meet.page.workers().find((w) => w.url().includes('gesture'));
  await worker!.evaluate(() => self.close()).catch(() => undefined);
  await meet.page.waitForTimeout(500);
  const dead = await answers();
  await expect.poll(answers, { timeout: 6000 }).toBeGreaterThan(dead + 2);
});

test.describe('sound', () => {
  test.use({ sound: 'tests/fixtures/speech.wav' });

  test('snaps get their microphone and their line back', async ({ meet }) => {
    // The first request for the line fails. The pause before the next one is cut short.
    await meet.page.evaluate(() => {
      const { ml } = (window as unknown as Inside).__cloak.cloak;
      const real = ml.request.bind(ml);
      let failed = false;
      ml.request = (type, ...rest) => {
        if (type !== 'line' || failed) return real(type, ...rest);
        failed = true;
        return Promise.reject(new Error('test'));
      };
      const wait = window.setTimeout.bind(window);
      window.setTimeout = ((f: () => void, ms: number) =>
        wait(f, ms === 30_000 ? 300 : ms)) as typeof window.setTimeout;
    });
    await meet.settings({ snapEnabled: true });
    await meet.open({ video: cloakCamera(), audio: { deviceId: { exact: MIC } } });
    await meet.loaded();
    const mic = (): Promise<string | undefined> =>
      meet.page.evaluate(() => (window as unknown as Inside).__cloak.cloak.snap.mic.track?.id);
    await expect.poll(mic, { timeout: 15_000 }).toBeTruthy();
    await expect
      .poll(() =>
        meet.page.evaluate(() => Boolean((window as unknown as Inside).__cloak.cloak.line?.samples)),
      )
      .toBe(true);
    const old = await mic();
    await meet.page.evaluate(() => (window as unknown as Inside).__cloak.cloak.snap.mic.track!.stop());
    await expect.poll(mic, { timeout: 3000 }).not.toBe(old);
    expect(
      await meet.page.evaluate(() => (window as unknown as Inside).__cloak.cloak.snap.mic.track!.readyState),
    ).toBe('live');
  });
});

test('changes made at the same moment are all kept', async ({ meet }) => {
  const [a, b] = [await meet.panel(), await meet.panel()];
  const save = (page: typeof a, patches: object[]): Promise<unknown> =>
    page.evaluate(
      (list) => Promise.all(list.map((patch) => chrome.runtime.sendMessage({ type: 'save', patch }))),
      patches,
    );
  await Promise.all([
    save(a, [{ fadeMs: 100 }, { dilatePx: 3 }, { featherPx: 5 }]),
    save(b, [{ nudgeS: 7 }, { snapSensitivity: 0.9 }, { captureDelayS: 9 }]),
  ]);
  const all = await Promise.all(
    (['fadeMs', 'dilatePx', 'featherPx', 'nudgeS', 'snapSensitivity', 'captureDelayS'] as const).map((k) =>
      meet.setting(k),
    ),
  );
  expect(all).toEqual([100, 3, 5, 7, 0.9, 9]);
});
