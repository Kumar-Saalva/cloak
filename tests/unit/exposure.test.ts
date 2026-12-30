import { describe, expect, it } from 'vitest';
import { blankPlate, type Plate } from '../../src/gl/room';
import { fitRoom } from '../../src/pipeline/align';
import { RoomMatcher, robustFit } from '../../src/pipeline/exposure';

const W = 256;
const H = 144;
const scene = (i: number, c: number): number => 60 + ((i * 7 + c * 31) % 120);
function image(f: (i: number, c: number) => number, w = W, h = H, alpha = 0): Uint8ClampedArray<ArrayBuffer> {
  const d = new Uint8ClampedArray(w * h * 4).fill(alpha);
  for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) d[i * 4 + c] = f(i, c);
  return d;
}

it('recovers gain and offset despite a third of the points being someone else', () => {
  const x = Array.from({ length: 900 }, (_, i) => 0.2 + (i % 60) / 100);
  const y = x.map((v, i) => (i % 3 ? 0.8 * v + 0.05 : 0.02));
  const [a, b] = robustFit(x, y);
  expect(a).toBeCloseTo(0.8, 1);
  expect(b).toBeCloseTo(0.05, 1);
});

it('matches the plate to new light, ignoring masked pixels, and holds when the person fills the view', () => {
  const m = new RoomMatcher();
  const plate = { width: W, height: H, rgba: new Uint8Array(image(scene, W, H, 255).buffer), captured: true };
  const person = (i: number): boolean => i % W < 100;
  const live = image((i, c) => (person(i) ? 250 : scene(i, c) * 0.85 + 10));
  const mask = {
    width: W,
    height: H,
    coverage: 0.4,
    motion: 0,
    head: null,
    left: 0,
    right: 0.4,
    data: new Uint8Array(W * H).map((_, i) => (person(i) ? 255 : 0)),
  };
  m.observe({ width: W, height: H, data: live } as ImageData);
  const fit = m.update(plate, mask);
  for (const c of [0, 1, 2] as const) {
    // What matters is the matched colour, not how it splits into gain and offset.
    expect(fit.gain[c] * 0.45 + fit.offset[c]).toBeCloseTo(0.45 * 0.85 + 10 / 255, 1.5);
  }
  expect(m.update(plate, { ...mask, data: new Uint8Array(W * H).fill(255) })).toEqual(fit);
});

describe('noticing that the room picture no longer fits', () => {
  const empty = {
    width: W,
    height: H,
    coverage: 0,
    motion: 0,
    head: null,
    left: 0,
    right: 1,
    data: new Uint8Array(W * H),
  };
  /** A picture with structure in both directions, optionally shifted. */
  const view = (dx: number) => (i: number, c: number) => {
    const x = Math.floor(((i % W) + dx) / 24);
    const y = Math.floor(i / W / 18);
    return 40 + ((x * 53 + y * 97 + c * 41) % 160);
  };
  type View = (i: number, c: number) => number;
  const run = (captured: boolean, live: View, frames: number, room: View = view(0)): RoomMatcher => {
    const m = new RoomMatcher();
    const plate = { width: W, height: H, rgba: new Uint8Array(image(room, W, H, 255).buffer), captured };
    for (let f = 0; f < frames; f++) {
      m.observe({ width: W, height: H, data: image(live) } as ImageData);
      m.update(plate, empty);
    }
    return m;
  };
  it('fires when the camera is bumped, after about a second', () => {
    expect(run(true, view(20), 10).moved).toBe(false);
    expect(run(true, view(20), 40).moved).toBe(true);
  });
  it('fires in front of a plain wall with only one shelf', () => {
    const shelf = (dx: number) => (i: number) => {
      const x = (i % W) + dx;
      return x > 160 && x < 220 && i > W * 40 ? 60 : 140;
    };
    expect(run(true, shelf(0), 60, shelf(0)).moved).toBe(false);
    expect(run(true, shelf(12), 40, shelf(0)).moved).toBe(true);
  });
  it('accepts a dimmer light, which matching can fix', () => {
    expect(run(true, (i, c) => view(0)(i, c) * 0.7, 60).moved).toBe(false);
  });
  it('accepts a passing change in a small part of the view', () => {
    expect(run(true, (i, c) => (i % W < 24 ? 250 : view(0)(i, c)), 60).moved).toBe(false);
  });
  it('lines the room picture up with the new view after a bump, in another light', () => {
    // 12 px right and 6 px down at the model's size.
    const w = 1280;
    const h = 720;
    const big = (dx: number, dy: number, n: number) => (i: number, c: number) => {
      const width = n * W;
      return view(0)(Math.floor(((i / width) | 0) / n + dy) * W + Math.floor((i % width) / n + dx), c);
    };
    const room = {
      width: w,
      height: h,
      rgba: new Uint8Array(image(big(20, 10, 5), w, h, 255).buffer),
      captured: true,
    };
    const m = new RoomMatcher();
    m.observe({ width: W, height: H, data: image((i, c) => big(32, 16, 1)(i, c) * 0.7 + 12) } as ImageData);
    const out = fitRoom(m.view(empty), room) as Plate;
    expect(out).toHaveProperty('rgba');
    const at = (p: { rgba: Uint8Array }, x: number, y: number): number[] => [
      ...p.rgba.subarray((y * w + x) * 4, (y * w + x) * 4 + 4),
    ];
    for (const [x, y] of [
      [300, 200],
      [700, 500],
      [900, 90],
    ] as const)
      expect(at(out, x, y)).toEqual(at(room, x + 60, y + 30));
    // Nothing is known about what has just come into view.
    expect(at(out, 1270, 300)[3]).toBe(0);
  });
  it('does not mistake another room for the same one', () => {
    const m = new RoomMatcher();
    const rgba = new Uint8Array(image(view(0), W, H, 255).buffer);
    m.observe({
      width: W,
      height: H,
      data: image(
        (i, c) => 40 + ((Math.floor((i % W) / 17) * 71 + Math.floor(i / W / 31) * 29 + c * 13) % 150),
      ),
    } as ImageData);
    expect(fitRoom(m.view(empty), { width: W, height: H, rgba, captured: false })).toBeNull();
  });
  it('learns a room it was given no picture of', () => {
    const m = new RoomMatcher();
    const blank = blankPlate();
    m.observe({ width: W, height: H, data: image(view(0)) } as ImageData);
    for (let f = 0; f < 60; f++) m.update(blank, empty);
    expect(m.moved).toBe(false);
    m.observe({ width: W, height: H, data: image(view(20)) } as ImageData);
    // It must notice the bump before it has quietly learned the new view.
    for (let f = 0; f < 40 && !m.moved; f++) m.update(blank, empty);
    expect(m.moved).toBe(true);
  });
});
