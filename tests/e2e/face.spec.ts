import { EFFECTS } from '../../src/effects';
import type { HandSides } from '../../src/pipeline/arms';
import type { Expressions } from '../../src/shared/ml-protocol';
import { faceResult } from '../face-poses';
import { expect, test, type Meet, type TestWindow } from './fixtures';

const wait = (meet: Meet, ms: number): Promise<void> => meet.page.waitForTimeout(ms);
const ALWAYS = {
  fire: { when: 'always' },
  sparkles: { when: 'always' },
  // Gentle as they come, these two hardly change a drawn face in the middle of the picture.
  beauty: { smooth: 1, light: 1 },
  framing: { close: 0.6 },
};
const FACE = EFFECTS.filter((e) => e.category === 'face').map((e) => e.id);
const quiet = (meet: Meet): string[] => {
  const all: string[] = [];
  meet.page.on('console', (m) => {
    if (m.text().includes('[cloak]')) all.push(m.text());
  });
  return all;
};

test.describe('a drawn head, seen by the real model', () => {
  test.use({ footage: 'head-still.mjpeg' });

  for (const part of [0, 1])
    test(`every face effect shows and goes away again (${part + 1} of 2)`, async ({ meet }) => {
      const errors = quiet(meet);
      await meet.open();
      await meet.loaded();
      await meet.settings({ effectParams: ALWAYS });
      for (const id of FACE.filter((_, i) => i % 2 === part)) {
        await meet.intent(`on:${id}`);
        await expect
          .poll(async () => (await meet.changed()) > (id === 'beauty' || id === 'bigeyes' ? 0.0005 : 0.003), {
            message: id,
            timeout: 12_000,
            intervals: [150],
          })
          .toBe(true);
        await meet.film(`fx-${id}`, 60, 1, 960);
        await meet.intent(`off:${id}`);
        // Raw frames can only come again once the effect has faded.
        const before = await meet.unprocessed();
        await expect.poll(async () => (await meet.unprocessed()) > before, { message: id }).toBe(true);
        expect((await meet.status())?.bypassed, id).toBe(false);
      }
      expect(errors).toEqual([]);
    });
});

/** The model's answers are given here, so the time and place of everything is known. */
test.describe('expressions', () => {
  test.use({ footage: 'head.mjpeg' });
  const show = (meet: Meet, e: Partial<Expressions> = {}): Promise<void> => meet.fakeFace(faceResult({}, e));
  const ids = async (meet: Meet): Promise<string[] | undefined> => (await meet.status())?.effects;
  const NOW = { timeout: 3000, intervals: [60] };

  test('mouth, brows, smile and two blinks start what they are set to', async ({ meet }) => {
    await meet.open();
    await meet.loaded();
    await show(meet);
    // Off until the user wants it.
    await show(meet, { jaw: 0.6 });
    await wait(meet, 600);
    expect(await ids(meet)).toEqual([]);
    await show(meet);
    await meet.settings({ expressionsEnabled: true });
    await wait(meet, 300);
    await show(meet, { jaw: 0.6 });
    await expect.poll(() => ids(meet), NOW).toEqual(['fire']);
    await show(meet);
    await expect.poll(() => ids(meet), NOW).toEqual([]);
    await show(meet, { smile: 0.8 });
    await expect.poll(() => ids(meet), NOW).toEqual(['sparkles']);
    await show(meet);
    await expect.poll(() => ids(meet), NOW).toEqual([]);
    await show(meet, { brow: 0.7 });
    await expect.poll(() => ids(meet), NOW).toEqual(['surprise']);
    await show(meet);
    await expect.poll(() => ids(meet), NOW).toEqual([]);

    await meet.intent('on:glasses');
    await wait(meet, 400);
    const blink = async (): Promise<void> => {
      for (let i = 0; i < 2; i++) {
        await show(meet, { blinkLeft: 0.7, blinkRight: 0.7 });
        await wait(meet, 130);
        await show(meet);
        await wait(meet, 150);
      }
    };
    await blink();
    await expect.poll(() => ids(meet), NOW).toEqual([]);
    await wait(meet, 1600);
    await blink();
    await expect.poll(() => ids(meet), NOW).toEqual(['glasses']);
  });

  test('ten seconds of calibration are stored and used', async ({ meet }) => {
    await meet.open();
    await meet.loaded();
    await show(meet);
    await meet.page.evaluate(() => {
      const w = window as unknown as {
        __cloak: { cloak: { calibration: { said: string } | null } };
        face: object;
      };
      // This person's mouth opens only a little.
      setInterval(() => {
        const said = w.__cloak.cloak.calibration?.said ?? '';
        const shut = said.startsWith('Close') ? 0.8 : 0.1;
        const expressions = {
          jaw: said.startsWith('Open') ? 0.3 : 0.02,
          brow: said.startsWith('Raise') ? 0.6 : 0.05,
          smile: said === 'Smile' ? 0.7 : 0.05,
          blinkLeft: shut,
          blinkRight: shut,
          pucker: 0,
          funnel: 0,
        };
        w.face = { ...w.face, expressions };
      }, 30);
    });
    await meet.command({ type: 'calibrate' });
    await expect
      .poll(() => meet.setting('faceCalibration'), { timeout: 16_000 })
      .toEqual({ blink: [0.1, 0.8], jaw: [0.02, 0.3], brow: [0.05, 0.6], smile: [0.05, 0.7] });
  });

  test('only the user is told that their eyes are closed', async ({ meet }) => {
    await meet.open();
    await meet.loaded();
    await meet.settings({ nudgeEnabled: true, nudgeS: 1 });
    await meet.page.evaluate(() => {
      const { cloak } = (window as unknown as { __cloak: { cloak: { toast(t: string): void } } }).__cloak;
      Object.assign(window, { told: [] as string[] });
      const real = cloak.toast.bind(cloak);
      cloak.toast = (t) => {
        (window as unknown as { told: string[] }).told.push(t);
        real(t);
      };
    });
    const before = await meet.debug();
    await show(meet, { blinkLeft: 0.7, blinkRight: 0.7 });
    await expect
      .poll(() => meet.page.evaluate(() => (window as unknown as { told: string[] }).told.join()), {
        timeout: 5000,
      })
      .toContain('Only you can see this');
    // Every frame left as the camera made it.
    expect((await meet.debug()).processed).toBe(before.processed);
  });
});

test.describe('with invisibility', () => {
  test.use({ footage: 'seated.mjpeg' });

  test('nothing worn or breathed shows an invisible person', async ({ meet }) => {
    await meet.open();
    await meet.capture();
    await meet.learnRoom();
    await expect.poll(async () => (await meet.visible()).area, { timeout: 15_000 }).toBeGreaterThan(0.1);
    await meet.fakeFace(faceResult({ x: 0.6 }, { jaw: 1, smile: 1, brow: 1 }));
    await meet.settings({ effectParams: ALWAYS });
    await meet.intent('vanish');
    await wait(meet, 1200);
    const found: Record<string, number> = {};
    for (const id of FACE) {
      await meet.intent(`on:${id}`);
      await wait(meet, id === 'avatar' ? 5000 : 900);
      found[id] = +(await meet.visible()).area.toFixed(4);
      await meet.intent(`off:${id}`);
      await wait(meet, 300);
    }
    console.log('visible while vanished', found);
    expect(Math.max(...Object.values(found))).toBeLessThan(0.006);
  });

  test('the avatar stands in for the person, and says when nobody is there', async ({ meet }) => {
    await meet.open();
    await meet.capture();
    await meet.learnRoom();
    await expect.poll(async () => (await meet.visible()).area, { timeout: 15_000 }).toBeGreaterThan(0.1);
    await meet.fakeFace(faceResult({ x: 0.6 }));
    await meet.intent('on:avatar');
    // It stands where the head is.
    await expect
      .poll(async () => (await meet.visible([0.2, 0.25, 0.47, 0.6])).area, { timeout: 15_000 })
      .toBeGreaterThan(0.2);
    await wait(meet, 800);
    // Nothing of the person is left at the far side.
    expect((await meet.visible([0.62, 0, 1, 1])).area).toBeLessThan(0.02);
    /** The colours where the tag appears: at the bottom, over the avatar. */
    const strip = (): Promise<number[]> =>
      meet.page.evaluate(() => {
        const d = (window as unknown as TestWindow).grab();
        return Array.from(
          { length: 40 * 12 },
          (_, i) => d[((152 + Math.floor(i / 40)) * 320 + 140 + (i % 40)) * 4]!,
        );
      });
    const differs = (a: number[], b: number[]): number =>
      a.filter((v, i) => Math.abs(v - b[i]!) > 40).length / a.length;
    // Not before a few seconds have passed: people look away.
    await meet.fakeFace(null);
    await wait(meet, 1500);
    const before = await strip();
    await wait(meet, 1000);
    expect(differs(await strip(), before)).toBeLessThan(0.1);
    await wait(meet, 3000);
    await meet.film('avatar-away', 60, 1, 960);
    for (let i = 0; i < 3; i++) {
      expect(differs(await strip(), before)).toBeGreaterThan(0.3);
      await wait(meet, 300);
    }
    expect((await meet.status())?.bypassed).toBe(false);
  });

  test('a file that is not an avatar changes nothing and says so', async ({ meet }) => {
    await meet.open();
    await meet.loaded();
    const panel = await meet.panel('Effects');
    await panel.getByLabel('Settings for').first().selectOption('avatar');
    const input = panel.locator('input[accept=".vrm"]');
    await input.setInputFiles({ name: 'x.vrm', mimeType: '', buffer: Buffer.from('hello') });
    await expect(panel.getByText('Choose a .vrm file.')).toBeVisible();
    // The right letters, but nothing behind them.
    await input.setInputFiles({ name: 'x.vrm', mimeType: '', buffer: Buffer.from('glTF nonsense') });
    await expect.poll(() => meet.setting('avatarId')).toBeTruthy();
    await panel.close();
    await meet.intent('on:avatar');
    await wait(meet, 3000);
    const still = await meet.page.evaluate(
      () => (window as unknown as TestWindow).__cloak.cloak.primary!.bypassed,
    );
    expect(still).toBe(false);
    expect(await meet.changed()).toBeLessThan(0.02);
  });
});

test.describe('a waving hand, seen by the real models', () => {
  test.use({ footage: 'arms-room.mjpeg' });

  test('the avatar waves too, and the real hand is not seen', async ({ meet }) => {
    await meet.open();
    // The hand in the clip makes a sign that Cloak knows.
    await meet.settings({ gestureEnabled: false });
    await meet.capture();
    await meet.learnRoom();
    await meet.intent('avatar:hoodie');
    /** How much is seen where the avatar's hand and the real one would be, while the avatar is there. */
    const look = async (arms: boolean): Promise<{ avatar: number; real: number }> => {
      const seen: [number, number][] = [];
      let sinceEmpty = 0;
      await expect
        .poll(
          async () => {
            // After a cut from an empty room the model takes a while to find the hand.
            const found = await meet.page.evaluate(() => {
              const { primary } = (window as unknown as TestWindow).__cloak.cloak;
              return (primary as unknown as { sides: HandSides }).sides.found(performance.now()).length > 0;
            });
            const there = (await meet.visible([0.35, 0.3, 0.55, 0.9])).area > 0.5 && (found || !arms);
            // The first pictures after an empty room do not count. The clip starts again after a while.
            sinceEmpty = there ? sinceEmpty + 1 : 0;
            if (sinceEmpty > 6)
              seen.push([
                (await meet.visible([0.59, 0.3, 0.75, 0.68])).area,
                (await meet.visible([0.78, 0.2, 1, 0.75])).area,
              ]);
            return seen.length;
          },
          { timeout: 40_000, intervals: [100] },
        )
        .toBeGreaterThan(20);
      const middle = (i: 0 | 1): number => seen.map((s) => s[i]).sort((a, b) => a - b)[10]!;
      return { avatar: middle(0), real: middle(1) };
    };
    const on = await look(true);
    await meet.film('avatar-arms', 60, 2, 960);
    await meet.settings({ effectParams: { avatar: { who: 'hoodie', arms: false } } });
    await wait(meet, 1000);
    const off = await look(false);
    console.log('arms on', on, 'arms off', off);
    expect(on.avatar).toBeGreaterThan(0.1);
    expect(on.real).toBeLessThan(0.02);
    expect(off.avatar).toBeLessThan(on.avatar / 2);
  });
});

test.describe('a waving hand without a photo of the room', () => {
  test.use({ footage: 'arms.mjpeg' });

  test('the real hand is not seen beside the one of the avatar', async ({ meet }) => {
    await meet.open();
    await meet.loaded();
    // The hand in the clip makes a sign that Cloak knows.
    await meet.settings({ gestureEnabled: false });
    await meet.intent('avatar:hoodie');
    await wait(meet, 5000);
    const found = (): Promise<boolean> =>
      meet.page.evaluate(() => {
        const { primary } = (window as unknown as TestWindow).__cloak.cloak;
        return (primary as unknown as { sides: HandSides }).sides.found(performance.now()).length > 0;
      });
    await expect.poll(found, { timeout: 20_000 }).toBe(true);
    /**
     * Shares of six seconds in which skin is seen at the right, where nothing in the room has its colour, and in
     * which the hand is recognised. Until it is found again after it was lost, it shows for a moment.
     */
    const watch = (): Promise<{ skin: number; found: number }> =>
      meet.page.evaluate(async () => {
        const { primary } = (window as unknown as TestWindow).__cloak.cloak;
        const { sides } = primary as unknown as { sides: HandSides };
        let [skin, found] = [0, 0];
        for (let k = 0; k < 60; k++) {
          const d = (window as unknown as TestWindow).grab();
          let n = 0;
          for (let y = 78; y < 135; y++)
            for (let x = 250; x < 320; x++) {
              const more = d[(y * 320 + x) * 4]! - d[(y * 320 + x) * 4 + 2]!;
              if (more > 38 && more < 90) n++;
            }
          if (n / (57 * 70) > 0.05) skin++;
          if (sides.found(performance.now()).length) found++;
          await new Promise((r) => setTimeout(r, 100));
        }
        return { skin: skin / 60, found: found / 60 };
      });
    const on = await watch();
    await meet.settings({ effectParams: { avatar: { who: 'hoodie', arms: false } } });
    await wait(meet, 1000);
    const off = await watch();
    console.log('arms on', on, 'arms off', off);
    expect(on.skin).toBeLessThan(0.1);
    expect(on.found).toBeGreaterThan(0.8);
    expect(off.skin).toBeGreaterThan(0.3);
  });
});

test('an effect that fails is switched off and shows nobody', async ({ meet }) => {
  await meet.open();
  await meet.capture();
  await meet.intent('vanish');
  await wait(meet, 1200);
  await meet.page.evaluate(() => {
    const { primary } = (window as unknown as { __cloak: { cloak: { primary: object } } }).__cloak.cloak;
    const { gpu } = (primary as { compositor: { gpu: { points(): void } } }).compositor;
    gpu.points = () => {
      throw new Error('made to fail');
    };
  });
  const before = await meet.debug();
  await meet.intent('on:confetti');
  await wait(meet, 1500);
  const after = await meet.debug();
  expect(after.processed).toBeGreaterThan(before.processed + 10);
  expect(after.passed).toBe(before.passed);
  expect((await meet.status())?.bypassed).toBe(false);
});
