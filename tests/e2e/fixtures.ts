import { chromium, test as base, type BrowserContext, type Page, type Worker } from '@playwright/test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { seen } from '../hand-poses';
import type { PosePoint } from '../../src/effects/types';
import type { FaceResult, Point } from '../../src/shared/ml-protocol';
import type { Command, Intent, Settings, Status } from '../../src/shared/types';

/** CLOAK_BUILD = the folder of another build, for comparing speeds with it. */
const EXTENSION = path.resolve(process.env.CLOAK_BUILD ?? '.output/chrome-mv3-e2e');
export const CAMERA = 'c10a'.repeat(16);
export const MIC = 'c10b'.repeat(16);

/** Meet's enforced policies, minus the report endpoints and long host list. */
const MEET_CSP = [
  "require-trusted-types-for 'script'",
  "script-src 'report-sample' 'nonce-e2e' 'unsafe-inline' 'unsafe-eval' 'strict-dynamic' https: http:; object-src 'none'; base-uri 'self'",
  "script-src 'unsafe-inline' 'unsafe-eval' blob: data: 'self' https://www.gstatic.com",
];

/** What the stub page and the e2e build put on window. */
export interface TestWindow {
  __cloak: {
    debug: { framesOpened: number; framesClosed: number; processed: number; passed: number; live: number };
    cloak: {
      primary: { real: MediaStreamTrack; bypassed: boolean } | null;
      mode: string;
      plate: { width: number; height: number; rgba: Uint8Array<ArrayBuffer> } | null;
    };
  };
  open(c: MediaStreamConstraints): Promise<{ label: string; type: string }>;
  stream: MediaStream;
  grab(): Uint8ClampedArray;
  level(ms: number): Promise<number>;
  room: Uint8ClampedArray;
}

const STUB = `<!doctype html><title>stub</title><video id="v" muted autoplay playsinline></video>
<script nonce="e2e">
  // Meet grabs its reference to getUserMedia early, so the stub does too.
  const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  const v = document.getElementById('v');
  window.open = async (c) => {
    window.stream = await gum(c);
    v.srcObject = window.stream;
    const t = window.stream.getVideoTracks()[0] ?? window.stream.getAudioTracks()[0];
    return { label: t.label, type: t.constructor.name };
  };
  const g = new OffscreenCanvas(320, 180).getContext('2d', { willReadFrequently: true });
  window.grab = () => { g.drawImage(v, 0, 0, 320, 180); return g.getImageData(0, 0, 320, 180).data; };
  window.level = async (ms) => {
    const ctx = (window.ac ??= new AudioContext());
    await ctx.resume();
    // One lasting listener per stream: on a busy computer a new one hears nothing for a while.
    if (window.heard?.stream !== window.stream) {
      window.heard?.src.disconnect();
      const src = ctx.createMediaStreamSource(new MediaStream(window.stream.getAudioTracks()));
      const an = ctx.createAnalyser(); an.fftSize = 32768; src.connect(an);
      window.heard = { stream: window.stream, src, an };
      await new Promise((r) => setTimeout(r, 1000));
    }
    const { an } = window.heard;
    // Everything since the last look, so that nothing short is missed when the page is busy.
    const buf = new Float32Array(an.fftSize); let peak = 0; let from = ctx.currentTime;
    const end = performance.now() + ms;
    while (performance.now() < end) {
      await new Promise((r) => setTimeout(r, 20));
      an.getFloatTimeDomainData(buf);
      const now = ctx.currentTime;
      const n = Math.min(buf.length, Math.ceil((now - from) * ctx.sampleRate));
      for (let i = buf.length - n; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i]));
      from = now;
    }
    return peak;
  };
</script>`;

export class Meet {
  constructor(
    readonly context: BrowserContext,
    readonly page: Page,
    private readonly worker: Worker,
  ) {}

  async goto(): Promise<void> {
    await this.page.goto('https://meet.google.com/cloak-e2e');
    // Grants the user activation that a real call gets from clicking "Join".
    await this.page.mouse.click(600, 400);
  }

  /** Sends a command the way the side panel does: extension API -> bridge -> hook. */
  command(command: Command): Promise<void> {
    return this.worker.evaluate(async (c) => {
      const [tab] = await chrome.tabs.query({ url: 'https://meet.google.com/*' });
      if (tab?.id) await chrome.tabs.sendMessage(tab.id, { type: 'command', command: c }).catch(() => null);
    }, command);
  }
  intent(intent: Intent): Promise<void> {
    return this.command({ type: 'intent', intent, source: 'ui' });
  }
  status(): Promise<Status | null> {
    return this.worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ url: 'https://meet.google.com/*' });
      if (!tab?.id) return null;
      const status: Status | null = await chrome.tabs.sendMessage(tab.id, { type: 'getStatus' });
      return status;
    });
  }
  settings(patch: Partial<Settings>): Promise<void> {
    return this.worker.evaluate(async (p) => {
      const { settings } = await chrome.storage.local.get('settings');
      await chrome.storage.local.set({ settings: { ...(settings as object), ...p } });
    }, patch);
  }

  open(
    constraints: MediaStreamConstraints = { video: cloakCamera() },
  ): Promise<{ label: string; type: string }> {
    return this.page.evaluate((c) => (window as unknown as TestWindow).open(c), constraints);
  }
  debug(): Promise<TestWindow['__cloak']['debug']> {
    return this.page.evaluate(() => ({ ...(window as unknown as TestWindow).__cloak.debug }));
  }

  /** One setting as stored; undefined while it has its default. */
  setting(key: keyof Settings): Promise<unknown> {
    return this.worker.evaluate(
      async (k) =>
        ((await chrome.storage.local.get('settings')).settings as Record<string, unknown> | undefined)?.[k],
      key,
    );
  }
  gestures(): Promise<Settings['gestures']> {
    return this.page.evaluate(
      () =>
        (window as unknown as { __cloak: { cloak: { settings: Settings } } }).__cloak.cloak.settings.gestures,
    );
  }
  /** Cloak's panel in a tab of its own, open at one of its parts. */
  async panel(part: string | null = 'Vanish'): Promise<Page> {
    if (part) await this.settings({ onboarded: true });
    const page = await this.context.newPage();
    await page.setViewportSize({ width: 420, height: 860 });
    await page.goto(new URL('/sidepanel.html', this.worker.url()).href);
    if (part) await page.getByRole('tab', { name: part }).click();
    return page;
  }

  /** Frames that went out as the camera made them. */
  async unprocessed(): Promise<number> {
    return (await this.debug()).passed;
  }

  /** Share of the picture (or of a part of it) that differs from the camera at the same moment. */
  changed(box = [0, 0, 1, 1]): Promise<number> {
    return this.page.evaluate(async ([x0, y0, x1, y1]) => {
      const w = window as unknown as TestWindow & { rawVideo?: HTMLVideoElement };
      if (!w.rawVideo?.srcObject) {
        const v = (w.rawVideo = document.createElement('video'));
        v.muted = true;
        v.srcObject = new MediaStream([w.__cloak.cloak.primary!.real.clone()]);
        await v.play();
        await new Promise((r) => v.requestVideoFrameCallback(r));
      }
      const g = new OffscreenCanvas(320, 180).getContext('2d')!;
      let least = 1;
      // The two streams are a frame or two apart, so the best fit of several moments counts.
      const raws: Uint8ClampedArray[] = [];
      for (let i = 0; i < 4; i++) {
        g.drawImage(w.rawVideo, 0, 0, 320, 180);
        raws.push(g.getImageData(0, 0, 320, 180).data);
        await new Promise((r) => setTimeout(r, 25));
      }
      const now = w.grab();
      for (const raw of raws) {
        let [n, all] = [0, 0];
        for (let y = Math.round(y0! * 180); y < y1! * 180; y++)
          for (let x = Math.round(x0! * 320); x < x1! * 320; x++, all++) {
            const i = (y * 320 + x) * 4;
            if (Math.max(...[0, 1, 2].map((k) => Math.abs(now[i + k]! - raw[i + k]!))) > 24) n++;
          }
        least = Math.min(least, n / all);
      }
      return least;
    }, box);
  }

  /** Answers for the hand and body models come from the test from now on. */
  fakeHands(): Promise<void> {
    return this.page.evaluate(() => {
      const w = window as unknown as {
        __cloak: { cloak: { ml: { request(type: string, ...rest: unknown[]): Promise<unknown> } } };
        hands: object;
        pose: unknown;
      };
      const { ml } = w.__cloak.cloak;
      const real = ml.request.bind(ml);
      [w.hands, w.pose] = [{ hands: [], world: [], sides: [] }, null];
      ml.request = (type, ...rest) =>
        type === 'gesture'
          ? Promise.resolve({ hits: [], ...w.hands })
          : type === 'pose'
            ? Promise.resolve(w.pose)
            : real(type, ...rest);
    });
  }
  setHands(hands: Point[][]): Promise<void> {
    return this.page.evaluate((h) => void ((window as unknown as { hands: unknown }).hands = h), {
      hands,
      world: hands.map((h) => seen(h).world),
      // The user faces the camera, so their left hand is at the right.
      sides: hands.map((h) => (h[0]![0] > 0.5 ? 'left' : 'right')),
    });
  }
  /** Answers of the face model come from the test from now on. Null = nobody is there. */
  fakeFace(face: FaceResult | null): Promise<void> {
    return this.page.evaluate(
      (f) => {
        const w = window as unknown as {
          __cloak: { cloak: { ml: { request(type: string, ...rest: unknown[]): Promise<unknown> } } };
          face?: unknown;
        };
        const { ml } = w.__cloak.cloak;
        const real = ml.request.bind(ml);
        if (w.face === undefined)
          ml.request = (type, ...rest) => (type === 'face' ? Promise.resolve(w.face) : real(type, ...rest));
        w.face = f && { points: Float32Array.from(f.points), expressions: f.expressions };
      },
      face && { points: [...face.points], expressions: face.expressions },
    );
  }
  setPose(pose: PosePoint[] | null): Promise<void> {
    return this.page.evaluate((p) => void ((window as unknown as { pose: unknown }).pose = p), pose);
  }

  /** No recogniser runs in test Chromium, so this stands in for the engine only. Call before `open`. */
  fakeSpeech(): Promise<void> {
    return this.page.evaluate(() => {
      const sessions: ((i: number, t: string, f: boolean) => void)[] = [];
      // The one for words on their own.
      const lone: typeof sessions = [];
      Object.assign(window, { sessions, lone });
      class FakeRecognition {
        onstart?: () => void;
        onresult?: (e: unknown) => void;
        static available = () => Promise.resolve('available');
        start(track?: MediaStreamTrack): void {
          const list = track instanceof MediaStreamTrackGenerator ? lone : sessions;
          list.push((resultIndex, transcript, isFinal) =>
            this.onresult?.({
              resultIndex,
              results: {
                length: resultIndex + 1,
                [resultIndex]: Object.assign([{ transcript }], { isFinal }),
              },
            }),
          );
          this.onstart?.();
        }
        abort(): void {
          this.onresult = undefined;
        }
      }
      Object.assign(window, { SpeechRecognition: FakeRecognition, webkitSpeechRecognition: FakeRecognition });
    });
  }
  /** Like the real API, updates to one utterance share an index. `session` -1 = the latest recogniser. */
  say(index: number, text: string, final: boolean, session = -1): Promise<void> {
    return this.page.evaluate(
      ([i, t, f, n]) =>
        (window as unknown as { sessions: ((i: number, t: string, f: boolean) => void)[] }).sessions.at(n)!(
          i,
          t,
          f,
        ),
      [index, text, final, session] as const,
    );
  }

  /** Resolves when the models have loaded, so effects can start. */
  async loaded(): Promise<void> {
    await test.expect.poll(async () => (await this.status())?.loaded, { timeout: 30_000 }).toBe(true);
  }

  async capture(): Promise<void> {
    await this.loaded();
    await test.expect
      .poll(
        async () => {
          await this.intent('capture');
          return (await this.status())?.capture;
        },
        { timeout: 20_000 },
      )
      .toBe('countdown');
    // Cloak gives up after a while, and the empty part of some clips may come just after that.
    await test.expect
      .poll(
        async () => {
          const step = (await this.status())?.capture;
          if (step === 'learning' || step === 'none') await this.intent('capture');
          return step;
        },
        { timeout: 40_000 },
      )
      .toBe('ready');
  }

  /**
   * Fraction of the picture that differs from the empty room, sampled every ~50 ms. The synthetic
   * room is known exactly, so this measures how much of the person still shows.
   */
  async residue(ms: number, save?: string): Promise<{ max: number; mean: number; over: number }> {
    const { shot, ...r } = await this.page.evaluate(async (duration) => {
      let shot = '';
      let worst = 0;
      const w = window as unknown as TestWindow;
      const seen: number[] = [];
      const end = performance.now() + duration;
      while (performance.now() < end) {
        const now = w.grab();
        // The scene's own brightness may drift, so measure against the room as currently lit. What is
        // left is the person, or a patch of room photo that does not match its surroundings.
        const shift = [0, 1, 2].map((k) => {
          const d: number[] = [];
          for (let i = k; i < now.length; i += 28) d.push((now[i] ?? 0) - (w.room[i] ?? 0));
          return d.sort((a, b) => a - b)[d.length >> 1] ?? 0;
        });
        let off = 0;
        for (let i = 0; i < now.length; i += 4) {
          const d = [0, 1, 2].map((k) =>
            Math.abs((now[i + k] ?? 0) - (w.room[i + k] ?? 0) - (shift[k] ?? 0)),
          );
          if (Math.max(...d) > 20) off++;
        }
        seen.push(off / (now.length / 4));
        if (off > worst) {
          worst = off;
          const c = document.createElement('canvas');
          c.width = 640;
          c.height = 360;
          c.getContext('2d')!.drawImage(document.querySelector('video')!, 0, 0, 640, 360);
          shot = c.toDataURL('image/png').split(',')[1] ?? '';
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      return {
        shot,
        max: Math.max(...seen),
        mean: seen.reduce((a, b) => a + b, 0) / seen.length,
        over: seen.filter((v) => v > 0.01).length / seen.length,
      };
    }, ms);
    if (save) await writeFile(`test-results/${save}.png`, Buffer.from(shot, 'base64'));
    return r;
  }
  /** Saves `count` pictures of the video, taken over `ms`, side by side in one file for looking at. */
  async film(name: string, ms: number, count: number, width = 480): Promise<void> {
    const b64 = await this.page.evaluate(
      async ([duration, n, w]) => {
        const h = (w * 9) / 16;
        const columns = Math.min(4, n);
        const c = document.createElement('canvas');
        c.width = w * columns;
        c.height = h * Math.ceil(n / columns);
        const g = c.getContext('2d')!;
        const start = performance.now();
        for (let i = 0; i < n; i++) {
          await new Promise((r) => setTimeout(r, start + ((i + 0.5) * duration) / n - performance.now()));
          const x = (i % columns) * w;
          g.drawImage(document.querySelector('video')!, x, Math.floor(i / columns) * h, w, h);
        }
        return c.toDataURL('image/jpeg', 0.9).split(',')[1] ?? '';
      },
      [ms, count, width] as const,
    );
    await writeFile(`test-results/${name}.jpg`, Buffer.from(b64, 'base64'));
  }

  /**
   * Uses the drawing of the room as the reference, for tests that take no photo. `view` is the part of it
   * that the camera sees, in pixels.
   */
  async drawRoom(view = [0, 0, 1280, 720], file = 'room.png'): Promise<void> {
    const png = (await readFile(`tests/fixtures/${file}`)).toString('base64');
    await this.page.evaluate(
      async ([b64, [x, y, w, h]]) => {
        const g = new OffscreenCanvas(320, 180).getContext('2d')!;
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        g.drawImage(await createImageBitmap(new Blob([bytes])), x!, y!, w!, h!, 0, 0, 320, 180);
        (window as unknown as TestWindow).room = g.getImageData(0, 0, 320, 180).data;
      },
      [png, view] as const,
    );
  }

  /** What differs from the empty room right now: how much of the picture, and its middle. */
  async visible(box = [0, 0, 1, 1]): Promise<{ area: number; x: number; y: number }> {
    return this.page.evaluate(([x0, y0, x1, y1]) => {
      const w = window as unknown as TestWindow;
      const now = w.grab();
      let [n, sx, sy, all] = [0, 0, 0, 0];
      for (let y = Math.round(y0! * 180); y < y1! * 180; y++)
        for (let x = Math.round(x0! * 320); x < x1! * 320; x++) {
          all++;
          const i = (y * 320 + x) * 4;
          if (Math.max(...[0, 1, 2].map((k) => Math.abs((now[i + k] ?? 0) - (w.room[i + k] ?? 0)))) <= 24)
            continue;
          n++;
          sx += x / 320;
          sy += y / 180;
        }
      return { area: n / all, x: sx / Math.max(1, n), y: sy / Math.max(1, n) };
    }, box);
  }

  /**
   * Uses the captured photo as the reference, since it has the video's exact colours. The drawing the
   * footage was made from proves that the photo itself shows an empty room.
   */
  async learnRoom(): Promise<void> {
    const png = (await readFile('tests/fixtures/room.png')).toString('base64');
    const wrong = await this.page.evaluate(async (b64) => {
      const w = window as unknown as TestWindow;
      const shrink = (img: CanvasImageSource): Uint8ClampedArray => {
        const g = new OffscreenCanvas(320, 180).getContext('2d')!;
        g.drawImage(img, 0, 0, 320, 180);
        return g.getImageData(0, 0, 320, 180).data;
      };
      const { width, height, rgba } = w.__cloak.cloak.plate!;
      w.room = shrink(await createImageBitmap(new ImageData(new Uint8ClampedArray(rgba), width, height)));
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const drawing = shrink(await createImageBitmap(new Blob([bytes])));
      let off = 0;
      for (let i = 0; i < drawing.length; i++) if (Math.abs((drawing[i] ?? 0) - (w.room[i] ?? 0)) > 32) off++;
      return off / drawing.length;
    }, png);
    test.expect(wrong).toBeLessThan(0.002);
  }
}

export function cloakCamera(): MediaTrackConstraints {
  return { deviceId: { exact: CAMERA }, width: 1280, height: 720, frameRate: 30 };
}

export const test = base.extend<{
  footage: string;
  sound: string;
  stub: boolean;
  extension: string;
  flags: string[];
  meet: Meet;
}>({
  /** The folder that Chrome loads. */
  extension: [EXTENSION, { option: true }],
  /** More command line flags for Chrome. */
  flags: [[], { option: true }],
  /** false = talk to the real meet.google.com. */
  stub: [true, { option: true }],
  footage: ['walk.mjpeg', { option: true }],
  /** WAV file for the microphone; empty = Chrome's beep every second. */
  sound: ['', { option: true }],
  meet: async ({ footage, sound, stub, extension, flags }, use) => {
    const profile = await mkdtemp(path.join(tmpdir(), 'cloak-e2e-'));
    const context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium',
      viewport: { width: 1280, height: 720 },
      args: [
        `--disable-extensions-except=${extension}`,
        `--load-extension=${extension}`,
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        `--use-file-for-fake-video-capture=${path.resolve('tests/fixtures', footage)}`,
        ...(sound ? [`--use-file-for-fake-audio-capture=${path.resolve(sound)}`] : []),
        // Integrated graphics are the target, and what most people have.
        ...(flags.includes('--force_high_performance_gpu') ? [] : ['--force_low_power_gpu']),
        ...flags,
      ],
    });
    // A missing button should fail soon, not at the end of the test's time.
    context.setDefaultTimeout(20_000);
    if (stub)
      await context.route('https://meet.google.com/**', (r) =>
        r.fulfill({
          contentType: 'text/html',
          // Joined with commas: that is how several CSP headers combine.
          headers: { 'content-security-policy': MEET_CSP.join(', ') },
          body: STUB,
        }),
      );
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    const meet = new Meet(context, context.pages()[0] ?? (await context.newPage()), worker);
    if (stub) await meet.goto();
    await use(meet);
    await context.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  },
});
export const { expect } = test;
