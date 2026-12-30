import { describe, expect, it } from 'vitest';
import { HandPace, PlaceTrial } from '../../src/pipeline/pace';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { stored } from '../../src/ml/task-file';
import { atPlace, keepLoader } from '../../src/ml/worker-rpc';
import { shrink, type Planes } from '../../src/pipeline/pixels';
import type { Place } from '../../src/shared/ml-protocol';

describe('small pictures of a frame', () => {
  /** A frame with one colour on the left and another on the right, given as brightness, blue and red part. */
  const frame = (w: number, h: number, left: number[], right: number[], two: boolean): Planes => {
    const stride = w + 6;
    const data = new Uint8Array(stride * h * 2).fill(99);
    const [u, v] = two ? [stride * h, stride * h + 1] : [stride * h, stride * h + (stride * h) / 4];
    const step = two ? 2 : 1;
    const cs = two ? stride : stride / 2;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) data[y * stride + x] = (x < w / 2 ? left : right)[0]!;
    for (let y = 0; y < h / 2; y++)
      for (let x = 0; x < w / 2; x++) {
        const c = x < w / 4 ? left : right;
        data[u + y * cs + x * step] = c[1]!;
        data[v + y * cs + x * step] = c[2]!;
      }
    return {
      ...{ data, width: w, height: h, step, full: false, hd: true },
      ...{ y: [0, stride], u: [u, cs], v: [v, cs] },
    };
  };
  // Pure red, and the white of HD video.
  const [red, white] = [
    [63, 102, 240],
    [235, 128, 128],
  ];
  it.each([
    ['I420', false],
    ['NV12', true],
  ])('have the right colours and no neighbours mixed in, from %s', (_, two) => {
    for (const [w, h] of [
      [256, 144],
      [480, 270],
      [320, 180],
    ] as const) {
      const out = shrink(frame(1280, 720, red, white, two), w, h);
      expect(out).toHaveLength(w * h * 4);
      const at = (x: number, y: number): number[] => [...out.slice((y * w + x) * 4, (y * w + x) * 4 + 4)];
      for (const y of [0, h >> 1, h - 1]) {
        const [r, g, b, a] = at(2, y) as [number, number, number, number];
        expect([r > 250, g < 6, b < 6, a]).toEqual([true, true, true, 255]);
        expect(Math.min(...at(w - 1, y))).toBeGreaterThan(252);
      }
    }
  });
  it('are means, and can also be larger than the frame', () => {
    const p = frame(64, 36, red, white, false);
    for (let i = 0; i < 70 * 36; i++) p.data[i] = i % 2 ? 235 : 16;
    p.data.fill(128, 70 * 36);
    const [r] = shrink(p, 16, 9);
    expect(r).toBeGreaterThan(124);
    expect(r).toBeLessThan(131);
    expect(shrink(p, 100, 60)).toHaveLength(24_000);
    expect(shrink(p, 100, 60).every((v) => v === 0 || v === 255)).toBe(true);
  });
});

describe('looking for hands', () => {
  const looks = (pace: HandPace, seconds: number, keen: boolean, from = 0, every = 3): number => {
    let n = 0;
    for (let i = 1; i <= seconds * 30; i++) if (pace.due(from + i * 33.3, i, every, keen)) n++;
    return n;
  };
  it('is rare until one shows, and rare again after three seconds without', () => {
    const pace = new HandPace();
    expect(looks(pace, 10, false)).toBeLessThanOrEqual(22);
    expect(looks(new HandPace(), 10, true)).toBeGreaterThan(45);
    pace.found(10_000);
    expect(looks(pace, 3, false, 10_000)).toBe(30);
    expect(looks(pace, 10, false, 13_100)).toBeLessThanOrEqual(22);
  });
});

describe('processor or graphics chip', () => {
  /** Runs a computer on which frames take so long. Returns where the models ended up. */
  const run = (times: Record<Place, number>, change = false): [Place, Place[]] => {
    const kept: Place[] = [];
    const t = new PlaceTrial('CPU', false, (p) => kept.push(p));
    for (let now = 0; now < 40_000; now += 33)
      t.sample(now, times[t.place], times[t.place] > 33, change && now > 20_000 ? 'other' : 'one');
    return [t.place, kept];
  };
  it('keeps what works, tries the other when slow, and takes the better one', () => {
    expect(run({ CPU: 20, GPU: 10 })).toEqual(['CPU', []]);
    expect(run({ CPU: 50, GPU: 25 })).toEqual(['GPU', ['GPU']]);
    expect(run({ CPU: 50, GPU: 60 })).toEqual(['CPU', ['CPU']]);
    expect(run({ CPU: 50, GPU: 49 })).toEqual(['CPU', ['CPU']]);
  });
  it('starts over when something else is switched on meanwhile', () => {
    const [, kept] = run({ CPU: 50, GPU: 25 }, true);
    expect(kept).toEqual([]);
  });
  it('is settled once it was measured', () => {
    const t = new PlaceTrial('GPU', true, () => expect.unreachable());
    for (let now = 0; now < 40_000; now += 33) t.sample(now, 90, true, '');
    expect(t.place).toBe('GPU');
  });
});

describe('changing places', () => {
  it('keeps the loader that MediaPipe throws away, for the next model', () => {
    const scope: { ModuleFactory?: unknown } = {};
    keepLoader(scope);
    keepLoader(scope);
    expect(scope.ModuleFactory).toBeUndefined();
    scope.ModuleFactory = 'loader';
    scope.ModuleFactory = undefined;
    expect(scope.ModuleFactory).toBe('loader');
  });
  it('finds the hand model inside the file of the gesture model', async () => {
    const file = new Uint8Array(await readFile('public/models/gesture_recognizer.task'));
    const model = stored(file, 'hand_landmarker.task');
    expect(model).toHaveLength(7_819_105);
    expect(createHash('sha256').update(model).digest('hex')).toBe(
      '1c454b1f487e6a9f46d1e2cda05454c00189735d250e427d3b472e30c843ede1',
    );
    expect(() => stored(file, 'nothing')).toThrow('nothing');
    expect(() => stored(new Uint8Array(5), 'x')).toThrow('x');
  });
  it('keeps the old model at work until the new one is there', async () => {
    const opened: { place: string; closed: boolean; done: () => void }[] = [];
    const get = atPlace(
      (place) =>
        new Promise<{ place: string; close(): void }>((resolve) => {
          const model = { place, closed: false, close: () => void (model.closed = true) };
          opened.push(Object.assign(model, { done: () => resolve(model) }));
        }),
    );
    // They are opened one after the other, which takes a moment.
    const moment = (): Promise<void> => new Promise((r) => setTimeout(r));
    const first = get('CPU');
    await moment();
    opened[0]!.done();
    expect((await first).place).toBe('CPU');
    expect((await get('GPU')).place).toBe('CPU');
    expect((await get('GPU')).place).toBe('CPU');
    await moment();
    expect(opened).toHaveLength(2);
    opened[1]!.done();
    await new Promise((r) => setTimeout(r));
    expect((await get('GPU')).place).toBe('GPU');
    expect(opened.map((o) => o.closed)).toEqual([true, false]);
    // Changed back before it was there: it is closed as soon as it comes.
    void get('CPU');
    await moment();
    expect((await get('GPU')).place).toBe('GPU');
    opened[2]!.done();
    await new Promise((r) => setTimeout(r));
    expect(opened.map((o) => o.closed)).toEqual([true, false, true]);
  });
});
