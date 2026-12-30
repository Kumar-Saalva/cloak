import { writeFile } from 'node:fs/promises';
import { cloakCamera, expect, MIC, test, type Meet, type TestWindow } from '../e2e/fixtures';
import type { Intent } from '../../src/shared/types';

/** Speeds as the viewer sees them. Run alone: `pnpm test:perf`. */
interface Report {
  fps: number;
  rawFrames: number;
  addedMs?: number | undefined;
  qualityStep?: number;
  frameGapMs: { p50: number; p95: number; p99: number; max: number };
}
async function measure(meet: Meet, name: string, ms: number): Promise<Report> {
  const report = await meet.page.evaluate(
    (duration) =>
      new Promise<Report>((done) => {
        const w = window as unknown as TestWindow;
        const v = document.querySelector('video')!;
        const { debug } = w.__cloak;
        const gaps: number[] = [];
        const start = performance.now();
        const passed = debug.passed;
        let last = start;
        const tick = (): void => {
          const now = performance.now();
          gaps.push(now - last);
          last = now;
          if (now - start < duration) return void v.requestVideoFrameCallback(tick);
          gaps.sort((a, b) => a - b);
          const q = (p: number): number => Math.round(gaps[Math.floor((gaps.length - 1) * p)] ?? 0);
          done({
            fps: +((gaps.length * 1000) / (now - start)).toFixed(1),
            rawFrames: debug.passed - passed,
            frameGapMs: { p50: q(0.5), p95: q(0.95), p99: q(0.99), max: q(1) },
          });
        };
        v.requestVideoFrameCallback(tick);
      }),
    ms,
  );
  const level = await meet.page.evaluate(
    () =>
      (window as unknown as { __cloak: { cloak: { primary: { quality: { level: number } } } } }).__cloak.cloak
        .primary.quality.level,
  );
  const result = { ...report, addedMs: (await meet.status())?.frameMs, qualityStep: level };
  console.log(name, JSON.stringify(result));
  await writeFile(`test-results/perf-${name.replaceAll(' ', '-')}.json`, JSON.stringify(result, null, 2));
  return result;
}

test('invisible for 60 seconds', async ({ meet }) => {
  await meet.open();
  await meet.capture();
  await meet.intent('vanish');
  await meet.page.waitForTimeout(3000);
  const r = await measure(meet, 'invisible', 60_000);
  expect(r.fps).toBeGreaterThanOrEqual(25);
  expect(r.rawFrames).toBe(0);
  expect(r.qualityStep).toBe(0);
  expect(r.addedMs).toBeLessThanOrEqual(24);
});

test.describe('hands in view', () => {
  test.use({ footage: 'waving.mjpeg' });
  test('invisible with a hand effect for 60 seconds', async ({ meet }) => {
    await meet.open();
    await meet.loaded();
    await meet.intent('vanish');
    await meet.intent('on:energy');
    await meet.page.evaluate(() => {
      const w = window as unknown as {
        __cloak: { cloak: { onHands(hands: unknown[], ...a: unknown[]): void } };
        seen: number;
      };
      const { cloak } = w.__cloak;
      const real = cloak.onHands.bind(cloak);
      w.seen = 0;
      cloak.onHands = (hands, ...a) => {
        if (hands.length) w.seen++;
        real(hands, ...a);
      };
    });
    await meet.page.waitForTimeout(3000);
    const r = await measure(meet, 'invisible with a hand effect', 60_000);
    const seen = await meet.page.evaluate(() => (window as unknown as { seen: number }).seen);
    console.log(`${(seen / 63).toFixed(1)} times a second with a hand`);
    expect(seen).toBeGreaterThan(200);
    expect(r.fps).toBeGreaterThanOrEqual(25);
    expect(r.rawFrames).toBe(0);
    expect(r.qualityStep).toBe(0);
  });
});

/** The longest time that the page could do nothing else, from now until `stop`. */
const watchPauses = (meet: Meet): Promise<void> =>
  meet.page.evaluate(() => {
    const w = window as unknown as { longest: number };
    w.longest = 0;
    let last = performance.now();
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      const now = performance.now();
      w.longest = Math.max(w.longest, now - last);
      last = now;
      setTimeout(() => port2.postMessage(0), 1);
    };
    port2.postMessage(0);
  });
const longestPause = (meet: Meet): Promise<number> =>
  meet.page.evaluate(() => (window as unknown as { longest: number }).longest);

test('ready soon after the camera starts', async ({ meet }) => {
  // The very first start on a computer takes longer, because Chrome prepares the models.
  const first = Date.now();
  await meet.open();
  await meet.loaded();
  console.log(`the very first time: ready after about ${Date.now() - first} ms`);
  expect(Date.now() - first).toBeLessThan(8000);
  await meet.page.waitForTimeout(2000);
  await meet.page.reload();
  await meet.page.waitForFunction(() => '__cloak' in window && 'open' in window);
  await watchPauses(meet);
  const ready = meet.page.evaluate(
    () =>
      new Promise<number>((done) => {
        const w = window as unknown as { __cloak?: { cloak: { ml: { ready: boolean } } } };
        const start = performance.now();
        const timer = setInterval(() => {
          if (!w.__cloak?.cloak.ml.ready) return;
          clearInterval(timer);
          done(performance.now() - start);
        }, 20);
      }),
  );
  await meet.open();
  // What others see while the models get going: the longest that one picture stays.
  const still = await meet.page.evaluate(
    () =>
      new Promise<number>((done) => {
        const v = document.querySelector('video')!;
        const start = performance.now();
        let [last, longest] = [start, 0];
        const tick = (): void => {
          const now = performance.now();
          longest = Math.max(longest, now - last);
          last = now;
          if (now - start < 9000) v.requestVideoFrameCallback(tick);
          else done(longest);
        };
        v.requestVideoFrameCallback(tick);
      }),
  );
  const pause = await longestPause(meet);
  console.log(
    `ready after ${(await ready).toFixed(0)} ms, longest pause ${pause.toFixed(0)} ms, longest still picture ${still.toFixed(0)} ms`,
  );
  expect(await ready).toBeLessThan(2500);
  expect(pause).toBeLessThan(800);
});

test('a restart of the camera does not hold up the page', async ({ meet }) => {
  await meet.open();
  await meet.loaded();
  // Long enough to have learned a room, which is then handed over.
  await meet.page.waitForTimeout(6000);
  await watchPauses(meet);
  await meet.page.evaluate(() => {
    for (const t of (window as unknown as TestWindow).stream.getTracks()) t.stop();
  });
  await meet.page.waitForTimeout(1500);
  const pause = await longestPause(meet);
  console.log(`longest pause while the camera stops ${pause.toFixed(0)} ms`);
  expect(pause).toBeLessThan(50);
});

test.describe('turned laptop', () => {
  test.use({ footage: 'turn.mjpeg' });
  test('neither a room photo nor fitting it to a new view holds up the video for long', async ({ meet }) => {
    await meet.open();
    await meet.loaded();
    await meet.page.waitForTimeout(1000);
    await watchPauses(meet);
    await meet.capture();
    const photo = await longestPause(meet);
    await meet.intent('vanish');
    await meet.page.waitForTimeout(1500);
    await meet.page.evaluate(() => void ((window as unknown as { longest: number }).longest = 0));
    await expect.poll(async () => (await meet.status())?.capture, { timeout: 25_000 }).toBe('moved');
    const fit = await longestPause(meet);
    console.log('longest pause: photo', Math.round(photo), 'ms, new view', Math.round(fit), 'ms');
    expect(photo).toBeLessThan(60);
    expect(fit).toBeLessThan(60);
  });
});

test.describe('writing', () => {
  test.use({ footage: 'writing.mjpeg' });
  test('reads the hand often enough', async ({ meet }) => {
    await meet.open();
    await meet.loaded();
    await meet.intent('on:draw');
    await meet.page.waitForTimeout(3000);
    await meet.page.evaluate(() => {
      const w = window as unknown as {
        __cloak: { cloak: { onHands(...a: unknown[]): void } };
        answers: number;
      };
      const { cloak } = w.__cloak;
      const real = cloak.onHands.bind(cloak);
      w.answers = 0;
      cloak.onHands = (...a) => {
        w.answers++;
        real(...a);
      };
    });
    const r = await measure(meet, 'writing', 10_000);
    const answers = (await meet.page.evaluate(() => (window as unknown as { answers: number }).answers)) / 10;
    console.log(`${answers.toFixed(1)} answers a second`);
    expect(answers).toBeGreaterThanOrEqual(20);
    expect(r.fps).toBeGreaterThanOrEqual(25);
  });
});

test.describe('playing the strings in the air', () => {
  test.use({ footage: 'two-hands.mjpeg' });
  test('sees both hands often enough, and soon', async ({ meet }) => {
    await meet.open();
    await meet.loaded();
    await meet.intent('on:strings');
    await meet.page.waitForTimeout(3000);
    await meet.page.evaluate(() => {
      const w = window as unknown as {
        __cloak: { cloak: { onHands(hands: unknown[], aspect: number, t: number): void } };
        looks: { hands: number; late: number }[];
      };
      const { cloak } = w.__cloak;
      const real = cloak.onHands.bind(cloak);
      w.looks = [];
      cloak.onHands = (hands, aspect, t) => {
        w.looks.push({ hands: hands.length, late: performance.now() - t * 1000 });
        real(hands, aspect, t);
      };
    });
    const r = await measure(meet, 'strings', 10_000);
    const looks = await meet.page.evaluate(
      () => (window as unknown as { looks: { hands: number; late: number }[] }).looks,
    );
    console.log(
      await meet.page.evaluate(() => {
        const p = (
          window as unknown as {
            __cloak: { cloak: { primary: { stages: Map<string, number>; place: { place: string } } } };
          }
        ).__cloak.cloak.primary;
        return `${p.place.place} ${[...p.stages].map(([k, v]) => `${k} ${v.toFixed(0)}`).join(', ')}`;
      }),
    );
    const late = looks.map((l) => l.late).sort((a, b) => a - b);
    const both = looks.filter((l) => l.hands === 2).length / looks.length;
    const [half, most] = [late[late.length >> 1]!, late[Math.floor(late.length * 0.95)]!];
    console.log(
      `${(looks.length / 10).toFixed(1)} answers a second, both hands in ${Math.round(both * 100)}%,`,
      `${Math.round(half)} ms late, 95% within ${Math.round(most)} ms`,
    );
    // A string is not missed between two looks, up to a fifth of a second apart.
    expect(looks.length / 10).toBeGreaterThanOrEqual(10);
    expect(both).toBeGreaterThan(0.8);
    expect(half).toBeLessThan(150);
    expect(r.fps).toBeGreaterThanOrEqual(24);
  });
});

test.describe('someone in view all the time', () => {
  test.use({ footage: 'present.mjpeg' });

  // No photo: the room is learned while the effect runs, which costs the most.
  for (const mode of ['vanish', 'predator', 'head', 'hands', 'chroma'] as const)
    test(mode, async ({ meet }) => {
      await meet.open();
      await meet.loaded();
      await meet.intent(mode);
      await meet.page.waitForTimeout(2000);
      const r = await measure(meet, mode, 15_000);
      expect(r.fps).toBeGreaterThanOrEqual(mode === 'head' ? 22 : 25);
      expect(r.rawFrames).toBe(0);
    });

  test('dust, over and over', async ({ meet }) => {
    await meet.open();
    await meet.loaded();
    const timer = (async () => {
      for (let i = 0; i < 6; i++) {
        await meet.intent('snap');
        await meet.page.waitForTimeout(2200);
      }
    })();
    const r = await measure(meet, 'dust', 13_000);
    await timer;
    expect(r.fps).toBeGreaterThanOrEqual(25);
  });

  test('visible, learning the room in the background', async ({ meet }) => {
    await meet.open();
    await meet.loaded();
    expect((await measure(meet, 'visible', 10_000)).fps).toBeGreaterThanOrEqual(28);
  });
});

test.describe('effects', () => {
  test.use({ footage: 'present.mjpeg' });

  // The costly ones, and what people are likely to run together. Each starts from a clean picture.
  const CASES: [name: string, ...intents: Intent[]][] = [
    ['blur', 'on:blur'],
    ['aurora and rain', 'on:aurora', 'on:rain'],
    ['portal and aura', 'on:portal', 'on:aura'],
    ['xray', 'on:xray'],
    ['clones and echo', 'on:clones', 'on:echo'],
    ['hologram and stars', 'on:hologram', 'on:stars'],
    ['cartoon', 'on:cartoon'],
    ['ascii', 'on:ascii'],
    ['pen and energy', 'on:draw', 'on:energy'],
    ['ocean', 'on:ocean'],
    ['fireplace and snow', 'on:fireplace', 'on:snow'],
    ['beach', 'on:beach'],
    ['city and rain', 'on:city', 'on:rain'],
    ['synthwave and vhs', 'on:synthwave', 'on:vhs'],
    ['invisible in the rain', 'vanish', 'on:rain', 'on:lightning'],
    ['seven at once', 'on:aurora', 'on:aura', 'on:clones', 'on:hologram', 'on:rain', 'on:glitch', 'on:timer'],
  ];
  for (const [name, ...intents] of CASES)
    test(name, async ({ meet }) => {
      await meet.open();
      await meet.loaded();
      for (const intent of intents) await meet.intent(intent);
      await meet.page.waitForTimeout(3000);
      const r = await measure(meet, name, 6000);
      // The aim is 25. One case varies by 4 fps with the heat of the laptop, so the limit is lower. Seven
      // at once is there to be known, not promised.
      expect(r.fps).toBeGreaterThanOrEqual(name === 'seven at once' ? 15 : 22);
      expect(r.rawFrames).toBe(0);
    });
});

test.describe('face', () => {
  test.use({ footage: 'head.mjpeg' });

  const CASES: [name: string, ...intents: Intent[]][] = [
    ['glasses', 'on:glasses'],
    ['glasses and blur', 'on:glasses', 'on:blur'],
    ['hat glasses moustache and blur', 'on:tophat', 'on:glasses', 'on:moustache', 'on:blur'],
    ['fire and lasers', 'on:fire', 'on:lasers'],
    ['touch-up and framing', 'on:beauty', 'on:framing'],
    ['big head', 'on:bighead'],
    ['avatar', 'on:avatar'],
  ];
  for (const [name, ...intents] of CASES)
    test(name, async ({ meet }) => {
      await meet.open();
      await meet.loaded();
      await meet.settings({ effectParams: { fire: { when: 'always' } } });
      for (const intent of intents) await meet.intent(intent);
      await meet.page.waitForTimeout(name === 'avatar' ? 6000 : 3000);
      const r = await measure(meet, name, 6000);
      expect(r.fps).toBeGreaterThanOrEqual(name === 'glasses and blur' ? 25 : 22);
      expect(r.rawFrames).toBe(0);
    });
});

test.describe('waving', () => {
  test.use({ footage: 'arms.mjpeg' });
  test('avatar that waves', async ({ meet }) => {
    await meet.open();
    await meet.loaded();
    // The hand in the clip makes a sign that Cloak knows.
    await meet.settings({ gestureEnabled: false });
    await meet.intent('avatar:hoodie');
    await meet.page.waitForTimeout(6000);
    const r = await measure(meet, 'avatar that waves', 6000);
    expect(r.fps).toBeGreaterThanOrEqual(22);
    expect(r.rawFrames).toBe(0);
  });
});

test.describe('talking', () => {
  test.use({ footage: 'head.mjpeg', sound: 'tests/fixtures/speech.wav' });

  // The most that sound can cost: captions that change all the time, a changed voice and the soundboard.
  test('avatar captions voice and sounds', async ({ meet }) => {
    await meet.fakeSpeech();
    await meet.open({ video: cloakCamera(), audio: { deviceId: { exact: MIC } } });
    await meet.loaded();
    for (const i of ['on:avatar', 'on:captions', 'voice:deep', 'sound:applause'] as const)
      await meet.intent(i);
    await meet.page.waitForTimeout(6000);
    const words = 'this is what somebody says when they talk for a long time without a pause'.split(' ');
    const talk = (async () => {
      for (let i = 1; i <= 24; i++) {
        await meet.say(0, words.slice(0, 1 + (i % words.length)).join(' '), false);
        await meet.page.waitForTimeout(250);
      }
    })();
    const r = await measure(meet, 'talking', 6000);
    await talk;
    expect(r.fps).toBeGreaterThanOrEqual(22);
    expect(r.rawFrames).toBe(0);
  });
});
