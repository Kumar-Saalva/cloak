import { EFFECTS } from '../../src/effects';
import { cloakCamera, expect, MIC, test, type Meet, type TestWindow } from './fixtures';
import { curl, fist, hand, person, point } from '../hand-poses';
import type { Point } from '../../src/shared/ml-protocol';

const wait = (meet: Meet, ms: number): Promise<void> => meet.page.waitForTimeout(ms);
/** Effects that show nothing until a hand, body or voice does something; tested on their own below. */
const NEED_HANDS = ['draw', 'strings', 'charge', 'energy', 'raise', 'captions'];
/** Tested on a drawn head, in face.spec.ts. */
const isFace = (id: string): boolean => EFFECTS.find((e) => e.id === id)?.category === 'face';
const problems = (meet: Meet): string[] => {
  const all: string[] = [];
  meet.page.on('console', (m) => {
    if (m.text().includes('[cloak]')) all.push(m.text());
  });
  return all;
};
/** Mean colour of a part of the picture. */
const colour = (meet: Meet, box: [number, number, number, number]): Promise<number[]> =>
  meet.page.evaluate(([x0, y0, x1, y1]) => {
    const now = (window as unknown as TestWindow).grab();
    const sum = [0, 0, 0];
    let n = 0;
    for (let y = Math.round(y0 * 180); y < y1 * 180; y++)
      for (let x = Math.round(x0 * 320); x < x1 * 320; x++, n++)
        for (let k = 0; k < 3; k++) sum[k]! += now[(y * 320 + x) * 4 + k]!;
    return sum.map((v) => v / n);
  }, box);
/** Stores a picture or video in the extension's library, as the panel does, and chooses it. */
async function backdrop(meet: Meet, type: string, make: string): Promise<void> {
  const panel = await meet.panel('Scenes');
  await panel.getByRole('heading', { name: 'Backgrounds' }).waitFor();
  const bytes = await panel.evaluate(async (kind) => {
    const c = document.createElement('canvas');
    [c.width, c.height] = [640, 480];
    const g = c.getContext('2d')!;
    g.fillStyle = '#00c800';
    g.fillRect(0, 0, 640, 480);
    if (kind === 'png') {
      const blob = await new Promise<Blob | null>((r) => c.toBlob(r));
      return [...new Uint8Array(await blob!.arrayBuffer())];
    }
    const chunks: Blob[] = [];
    const rec = new MediaRecorder(c.captureStream(30), { mimeType: 'video/webm' });
    rec.ondataavailable = (e) => chunks.push(e.data);
    const done = new Promise((r) => (rec.onstop = r));
    rec.start();
    for (let i = 0; i < 20; i++) {
      g.fillRect(0, 0, 640, 480);
      await new Promise((r) => setTimeout(r, 50));
    }
    rec.stop();
    await done;
    return [...new Uint8Array(await new Blob(chunks).arrayBuffer())];
  }, make);
  await panel
    .locator('input[type=file][accept="image/*,video/*"]')
    .setInputFiles({ name: `x.${make}`, mimeType: type, buffer: Buffer.from(bytes) });
  await expect.poll(() => meet.setting('backdropId')).toBeTruthy();
  await panel.close();
}

test.describe('someone in view', () => {
  test.use({ footage: 'present.mjpeg' });

  for (const half of [0, 1])
    test(`every effect changes the picture and goes away again (${half + 1} of 2)`, async ({ meet }) => {
      const errors = problems(meet);
      await meet.open();
      await meet.loaded();
      await meet.settings({ effectParams: { nametag: { name: 'Asha Rao', title: 'Design' }, xray: {} } });
      const plain = EFFECTS.filter((e) => !NEED_HANDS.includes(e.id) && !isFace(e.id) && e.id !== 'image');
      for (const e of plain.filter((_, i) => i % 2 === half)) {
        await meet.intent(`on:${e.id}`);
        // Clear of the raw camera by a wide margin: at least 0.1% of the picture.
        await expect
          .poll(async () => (await meet.changed()) > 0.001, {
            message: e.id,
            timeout: 6000,
            intervals: [150],
          })
          .toBe(true);
        await wait(meet, 500);
        await meet.film(`fx-${e.id}`, 60, 1, 960);
        await meet.intent(`off:${e.id}`);
        // Raw frames can only come again once the effect has faded.
        const before = await meet.unprocessed();
        await expect.poll(async () => (await meet.unprocessed()) > before, { message: e.id }).toBe(true);
        expect((await meet.status())?.bypassed, e.id).toBe(false);
      }
      expect(errors).toEqual([]);
    });

  test('the own picture and video go behind the person', async ({ meet }) => {
    await meet.open();
    await meet.loaded();
    await meet.intent('on:image');
    expect((await meet.status())?.effects).toEqual([]);
    for (const [type, make] of [
      ['image/png', 'png'],
      ['video/webm', 'webm'],
    ] as const) {
      await backdrop(meet, type, make);
      await meet.intent('on:image');
      await expect
        .poll(async () => (await colour(meet, [0.02, 0.02, 0.2, 0.3]))[0], { timeout: 8000 })
        .toBeLessThan(25);
      const [, g = 0] = await colour(meet, [0.02, 0.02, 0.2, 0.3]);
      expect(g).toBeGreaterThan(180);
      expect(g).toBeLessThan(215);
      // Of the person nothing is green.
      await wait(meet, 400);
      const share = await meet.page.evaluate(() => {
        const d = (window as unknown as TestWindow).grab();
        let n = 0;
        for (let i = 0; i < d.length; i += 4) if (d[i + 1]! < 150 || d[i]! > 60) n++;
        return n / (d.length / 4);
      });
      await meet.film(`backdrop-${make}`, 60, 1, 960);
      expect(share).toBeGreaterThan(0.12);
      expect(share).toBeLessThan(0.4);
      await meet.intent('off:image');
      await meet.settings({ backdropId: '' });
      await wait(meet, 500);
    }
  });

  test('stacks: background, weather, body, filter and card together', async ({ meet }) => {
    const errors = problems(meet);
    await meet.open();
    await meet.loaded();
    for (const id of ['aurora', 'rain', 'aura', 'hologram', 'clones', 'vhs', 'timer'])
      await meet.intent(`on:${id}`);
    await wait(meet, 2500);
    await meet.film('stack', 100, 1, 960);
    const s = await meet.status();
    expect(s?.effects).toHaveLength(7);
    expect(s?.bypassed).toBe(false);
    console.log('seven effects at once', s?.fps, 'fps', s?.frameMs, 'ms');
    await meet.intent('normal');
    await expect.poll(async () => (await meet.status())?.effects).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('hand effects follow the hands', async ({ meet }) => {
    await meet.open();
    await meet.loaded();
    await meet.fakeHands();
    await meet.settings({ gestures: { ...(await meet.gestures()), Closed_Fist: '', Open_Palm: '' } });

    // It would turn round for others while this test still looks at it.
    await meet.settings({ effectParams: { draw: { readable: false } } });
    // Drawing: a line from left to right at 30% height, in the chosen colour.
    await meet.intent('colour:draw=#ff3b3b');
    // While no hand is there, Cloak looks for one only a few times a second.
    await meet.setHands([point([0.15, 0.3])]);
    await wait(meet, 300);
    for (let i = 0; i <= 14; i++) {
      // Now and then the model loses the hand, or takes it for an open one. The line must not break.
      const tip: Point = [0.15 + 0.05 * i, 0.3];
      await meet.setHands(i % 5 === 3 ? [] : i % 5 === 1 ? [hand([tip[0], tip[1] + 0.24])] : [point(tip)]);
      await wait(meet, 90);
    }
    await meet.setHands([]);
    await wait(meet, 500);
    await meet.film('draw', 60, 1, 960);
    const ink = (): Promise<number> => meet.changed([0.2, 0.25, 0.8, 0.35]);
    expect(await ink()).toBeGreaterThan(0.15);
    for (let x = 0.2; x < 0.75; x += 0.05)
      expect(await meet.changed([x, 0.25, x + 0.05, 0.35])).toBeGreaterThan(0.05);
    // Curling the finger stops the line, although the hand moves on; straight again, it goes on.
    const strip = (from: number, to: number): Promise<number> => meet.changed([from, 0.5, to, 0.6]);
    for (let i = 0; i <= 14; i++) {
      const tip: Point = [0.15 + 0.05 * i, 0.55];
      await meet.setHands([i >= 5 && i <= 9 ? curl(tip, 0.8) : point(tip)]);
      await wait(meet, 130);
    }
    await meet.setHands([]);
    await wait(meet, 500);
    await meet.film('draw-gap', 60, 1, 960);
    expect(await strip(0.18, 0.34)).toBeGreaterThan(0.1);
    await expect.poll(() => strip(0.42, 0.57), { timeout: 3000, intervals: [100] }).toBeLessThan(0.03);
    expect(await strip(0.68, 0.82)).toBeGreaterThan(0.1);
    // One line back, then all of them, and those again.
    await meet.intent('undo');
    await wait(meet, 300);
    await expect.poll(() => strip(0.68, 0.82), { timeout: 2000, intervals: [100] }).toBeLessThan(0.02);
    expect(await strip(0.18, 0.34)).toBeGreaterThan(0.1);
    await meet.intent('erase');
    await meet.intent('undo');
    await wait(meet, 300);
    expect(await strip(0.18, 0.34)).toBeGreaterThan(0.1);
    await meet.intent('erase');
    // Polled: when the clip starts over, the camera and the result differ for a moment by themselves.
    await wait(meet, 300);
    await expect.poll(ink, { timeout: 2000, intervals: [100] }).toBeLessThan(0.02);
    await meet.intent('off:draw');

    await meet.intent('on:charge');
    const at: Point = [0.15, 0.6];
    await meet.setHands([fist(at)]);
    await wait(meet, 2000);
    await meet.film('charge', 60, 1, 960);
    expect(await meet.changed([0.05, 0.4, 0.25, 0.7])).toBeGreaterThan(0.4);
    await meet.setHands([]);
    await meet.intent('off:charge');
    await wait(meet, 500);

    await meet.intent('on:energy');
    await meet.setHands([hand([0.46, 0.65], 0.12), hand([0.54, 0.65], 0.12)]);
    await wait(meet, 1800);
    await meet.film('energy', 60, 1, 960);
    expect(await meet.changed([0.4, 0.35, 0.6, 0.75])).toBeGreaterThan(0.3);
    await meet.setHands([hand([0.42, 0.7], 0.2), hand([0.58, 0.7], 0.2)]);
    await expect.poll(() => meet.changed(), { timeout: 3000, intervals: [60] }).toBeGreaterThan(0.6);
    await meet.film('beam', 60, 1, 960);
  });

  test('a raised hand shows a hand, and presses the button in Meet only if asked', async ({ meet }) => {
    await meet.open();
    await meet.loaded();
    await meet.fakeHands();
    await meet.page.evaluate(() => {
      const b = document.createElement('button');
      b.setAttribute('aria-label', 'Raise hand (ctrl + alt + h)');
      b.onclick = () => (b.dataset.pressed = String(Number(b.dataset.pressed ?? 0) + 1));
      document.body.append(b);
    });
    const presses = (): Promise<string | undefined> =>
      meet.page.evaluate(() => document.querySelector('button')!.dataset.pressed);
    await meet.intent('on:raise');
    await meet.setPose(person({ raised: true }));
    await expect.poll(() => meet.changed([0.82, 0.05, 0.98, 0.35]), { timeout: 5000 }).toBeGreaterThan(0.12);
    expect(await presses()).toBeUndefined();
    await meet.setPose(person());
    await expect.poll(() => meet.changed([0.82, 0.05, 0.98, 0.35]), { timeout: 5000 }).toBeLessThan(0.02);
    await meet.settings({ effectParams: { raise: { meet: true } } });
    await meet.setPose(person({ raised: true }));
    await expect.poll(presses, { timeout: 5000 }).toBe('1');
    await wait(meet, 1000);
    expect(await presses()).toBe('1');
    // In another language only the icon tells which button it is.
    await meet.setPose(person());
    await meet.page.evaluate(() => {
      const b = document.querySelector('button')!;
      b.setAttribute('aria-label', 'Hand heben');
      b.append(Object.assign(document.createElement('i'), { textContent: 'back_hand' }));
    });
    await wait(meet, 1500);
    await meet.setPose(person({ raised: true }));
    await expect.poll(presses, { timeout: 5000 }).toBe('2');
  });
});

test.describe('with invisibility', () => {
  test.use({ footage: 'seated.mjpeg' });

  test('no effect brings back a person who has vanished', async ({ meet }) => {
    await meet.open();
    await meet.capture();
    await meet.learnRoom();
    await expect.poll(async () => (await meet.visible()).area, { timeout: 15_000 }).toBeGreaterThan(0.1);
    await meet.intent('vanish');
    await wait(meet, 1200);
    const found: Record<string, number> = {};
    for (const id of [
      'aura',
      'xray',
      'clones',
      'echo',
      'giant',
      'tiny',
      'hologram',
      'matrix',
      'blur',
    ] as const) {
      await meet.intent(`on:${id}`);
      await wait(meet, 1300);
      const shows = id === 'blur' ? 0 : (await meet.visible()).area;
      found[id] = +shows.toFixed(4);
      await meet.intent(`off:${id}`);
      await wait(meet, 300);
    }
    console.log('visible while vanished', found);
    expect(Math.max(...Object.values(found))).toBeLessThan(0.006);

    // A replaced background must be whole where the person sits.
    await backdrop(meet, 'image/png', 'png');
    await meet.intent('on:image');
    await wait(meet, 1500);
    const hole = await meet.page.evaluate(() => {
      const d = (window as unknown as TestWindow).grab();
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i + 1]! - 200) > 30 || d[i]! > 40) n++;
      return n / (d.length / 4);
    });
    expect(hole).toBeLessThan(0.003);
  });

  test('tiny leaves an empty room behind, and stepping through the portal hides and returns', async ({
    meet,
  }) => {
    await meet.open();
    await meet.capture();
    await meet.learnRoom();
    await expect.poll(async () => (await meet.visible()).area, { timeout: 15_000 }).toBeGreaterThan(0.1);
    await wait(meet, 500);
    const all = await meet.visible();
    await meet.intent('on:tiny');
    await wait(meet, 900);
    const tiny = await meet.visible();
    await meet.film('tiny', 60, 1, 960);
    // 45% of the height and of the width: a fifth of the area, at the bottom.
    expect(tiny.area).toBeLessThan(all.area * 0.35);
    expect(tiny.area).toBeGreaterThan(all.area * 0.08);
    expect((await meet.visible([0, 0, 1, 0.45])).area).toBeLessThan(0.004);
    await meet.intent('off:tiny');
    await wait(meet, 500);

    await meet.intent('step');
    await meet.film('step', 1500, 8);
    await wait(meet, 300);
    await meet.intent('off:portal');
    await wait(meet, 500);
    expect((await meet.visible()).area).toBeLessThan(0.005);
    expect((await meet.status())?.mode).toBe('full');
    await meet.intent('step');
    await wait(meet, 1900);
    await meet.intent('off:portal');
    await wait(meet, 500);
    expect((await meet.visible()).area).toBeGreaterThan(0.08);
  });

  test('scenes set mode and effects at once', async ({ meet }) => {
    await meet.open();
    await meet.capture();
    await meet.intent('scene:wizard');
    await expect.poll(async () => (await meet.status())?.mode).toBe('predator');
    expect((await meet.status())?.effects).toEqual(['aura']);
    await meet.intent('scene:storm');
    await expect.poll(async () => (await meet.status())?.mode).toBe('none');
    expect((await meet.status())?.effects).toEqual(['rain', 'lightning']);
  });
});

test('without the models, simple effects still run', async ({ meet }) => {
  await meet.context.route('**/*.tflite', (r) => r.abort());
  await meet.open();
  await meet.intent('on:cartoon');
  await expect.poll(() => meet.changed(), { timeout: 8000 }).toBeGreaterThan(0.02);
});

test('voice switches effects on, off and changes their colour', async ({ meet }) => {
  await meet.fakeSpeech();
  await meet.open({ audio: { deviceId: { exact: MIC } }, video: cloakCamera() });
  await meet.loaded();
  await expect.poll(async () => (await meet.status())?.voice).toBe('listening');
  await meet.command({ type: 'ptt', down: true });
  let i = 0;
  const expectOn = async (text: string, ids: string[]): Promise<void> => {
    await meet.say(i++, text, true);
    await expect.poll(async () => (await meet.status())?.effects, { message: text }).toEqual(ids);
  };
  await expectOn('make it rain', ['rain']);
  await expectOn('hologram', ['rain', 'hologram']);
  await expectOn('aura red', ['rain', 'hologram', 'aura']);
  await expectOn('stop weather', ['hologram', 'aura']);
  await expectOn('stop hologram', ['aura']);
  await expectOn('scene storm', ['rain', 'lightning']);
  await expectOn('normal', []);
});
