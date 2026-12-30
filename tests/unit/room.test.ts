import { describe, expect, it } from 'vitest';
import { findView, greyOf, warpPlate, type Warp } from '../../src/pipeline/align';
import { FrameStack } from '../../src/pipeline/pixels';
import { ENOUGH_KNOWN, percent } from '../../src/ui/modes';

const W = 1280;
const H = 720;
const aspect = H / W;
/** Boxes of many sizes on a wall, softened at their edges like a camera would. */
const BOXES = Array.from({ length: 26 }, (_, i) => {
  const r = (k: number): number => ((i * 7919 + k * 104729 + i * i * 31) % 997) / 997;
  return { x: r(1) * 2.8 - 1.4, y: r(2) * 1.6 - 0.8, w: 0.06 + r(3) * 0.3, h: 0.05 + r(4) * 0.25, c: r(5) };
});
const light = (x: number, y: number): number => {
  let v = 128 + x * 12;
  for (const b of BOXES) {
    const inside = Math.min(b.w - Math.abs(x - b.x), b.h - Math.abs(y - b.y));
    const k = Math.min(1, Math.max(0, inside / 0.008 + 0.5));
    v += (30 + b.c * 190 - v) * k;
  }
  return v;
};
/** The room through a camera that has moved. */
function shoot(warp: Warp, w: number, h: number, gain = 1, plus = 0): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(w * h * 4).fill(255);
  for (let j = 0, o = 0; j < h; j++)
    for (let i = 0; i < w; i++, o += 4) {
      const x = (i + 0.5) / (w / 2) - 1;
      const y = ((j + 0.5) / (h / 2) - 1) * aspect;
      const z = warp[6]! * x + warp[7]! * y + 1;
      const v = light(
        (warp[0]! * x + warp[1]! * y + warp[2]!) / z,
        (warp[3]! * x + warp[4]! * y + warp[5]!) / z,
      );
      out[o] = out[o + 1] = out[o + 2] = v * gain + plus;
    }
  return out;
}
const still: Warp = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const moved = (degrees: number, zoom: number, x: number, y: number, tilt = 0): Warp => {
  const [c, s] = [Math.cos((degrees * Math.PI) / 180) * zoom, Math.sin((degrees * Math.PI) / 180) * zoom];
  return [c, -s, x, s, c, y, tilt, -tilt, 1];
};

describe('a room photo after a bump', () => {
  const photo = { width: W, height: H, rgba: shoot(still, W, H), captured: true };
  const room = greyOf(photo, 256, 144);
  /** The new view in another light, with somebody in the middle of it. */
  const live = (warp: Warp): ReturnType<typeof greyOf> => {
    const g = greyOf(
      { width: 256, height: 144, rgba: shoot(warp, 256, 144, 0.8, 12), captured: false },
      256,
      144,
    );
    for (let i = 0; i < g.ok.length; i++) {
      const [x, y] = [(i % 256) / 256, Math.floor(i / 256) / 144];
      if (Math.abs(x - 0.45) < 0.17 && y > 0.2) g.ok[i] = 0;
    }
    return g;
  };

  it.each([
    ['turned by 2 degrees and 3 % closer', moved(2, 1.03, 0, 0)],
    ['turned the other way, further off, and to the side', moved(-3, 0.96, 0.1, -0.06)],
    ['tilted', moved(1, 1, 0.04, 0.08, 0.04)],
  ])('fits again when the laptop was %s', (_, warp) => {
    const view = findView(live(warp), room, aspect);
    expect(view.shift).toBeNull();
    expect(view.score).toBeGreaterThan(0.75);
    const out = warpPlate(photo, view.warp).rgba;
    const want = shoot(warp, W, H);
    let [off, n] = [0, 0];
    for (let i = 0; i < out.length; i += 4) {
      if (!out[i + 3]) continue;
      n++;
      if (Math.abs(out[i]! - want[i]!) > 24) off++;
    }
    expect(n / (W * H)).toBeGreaterThan(0.8);
    expect(off / n).toBeLessThan(0.01);
  });
  it('stays as sharp as it is when a plain shift is enough', () => {
    const view = findView(live(moved(0, 1, 0.1, 0.05)), room, aspect);
    expect(view.shift?.x).toBeCloseTo(0.05, 2);
  });
  it('does not move when only something large has come into view', () => {
    const g = live(still);
    for (let i = 0; i < g.v.length; i++)
      if (i % 256 > 170 && i % 256 < 220 && i > 256 * 30 && i < 256 * 100)
        g.v[i] = (i % 256) % 12 < 6 ? 230 : 20;
    expect(findView(g, room, aspect).far).toBeLessThan(0.7 / 256);
  });
});

it('somebody who walks through while the room is photographed leaves no trace', () => {
  const [w, h, n] = [320, 180, 13];
  const stack = new FrameStack();
  let seed = 1;
  const noise = (): number => ((seed = (seed * 48271) % 2147483647) / 2147483647 - 0.5) * 12;
  const wall = (x: number, y: number): number => 60 + ((x >> 4) + (y >> 4)) * 4;
  for (let f = 0; f < n; f++) {
    const d = new Uint8ClampedArray(w * h * 4).fill(255);
    // A third of the picture wide, and across it in the time that the photo takes.
    const left = -100 + f * 32;
    for (let y = 0, o = 0; y < h; y++)
      for (let x = 0; x < w; x++, o += 4)
        for (let c = 0; c < 3; c++)
          d[o + c] = (x > left && x < left + 100 && y > 40 ? 225 : wall(x, y)) + noise();
    stack.addPixels(d, w, h);
  }
  let done = stack.work(2);
  while (!done) done = stack.work(2);
  let [worst, sum] = [0, 0];
  for (let y = 0, o = 0; y < h; y++)
    for (let x = 0; x < w; x++, o += 4) {
      const off = Math.abs(done.rgba[o]! - wall(x, y));
      worst = Math.max(worst, off);
      sum += off;
    }
  expect(worst).toBeLessThan(10);
  // Cleaner than a single frame, whose noise is 3 on average.
  expect(sum / (w * h)).toBeLessThan(1.6);
});

it('says 100 % only when all of the room is known', () => {
  expect([percent(0.999), percent(1), percent(0.854)]).toEqual(['99 %', '100 %', '85 %']);
  expect(ENOUGH_KNOWN).toBeLessThan(1);
});
