import { describe, expect, it } from 'vitest';
import { inRangeOf, oklab, placesFor, type Guide } from '../../src/effects/pixel-remix/guide';
import { guideOf, measured, type Placed } from '../../src/effects/pixel-remix/portrait';
import { layout } from '../../src/effects/pixel-remix';
import { bodyOf, theUser, toBody, type Body, type Outline } from '../../src/effects/pixel-remix/body';
import { Exit } from '../../src/effects/pixel-remix/exit';
import { FLY_S } from '../../src/effects/pixel-remix/flight';
import { Tracker } from '../../src/effects/pixel-remix/track';
import { Links } from '../../src/effects/pixel-remix/links';
import { RemixSession, UNUSED, type RemixAsk } from '../../src/effects/pixel-remix/session';
import { firstCells, RemixSolver } from '../../src/effects/pixel-remix/solver';
import type { Active } from '../../src/effects/runner';
import type { PosePoint } from '../../src/effects/types';
import type { Mask } from '../../src/shared/ml-protocol';

/** From the reference solver, with the same numbers. */
const REFERENCE = [25, 37, 26, 1, 9, 12, 47, 7, 48, 6, 0, 29, 22, 36, 31, 38];
const G = 96;
const N = G * G;
/** The same numbers every time. */
function dice(seed = 7): () => number {
  let r = seed;
  return () => (r = (r * 48271) % 2147483647) / 2147483647;
}
const cellsWhere = (inside: (x: number, y: number) => boolean): Uint8Array =>
  Uint8Array.from({ length: N }, (_, i) => (inside(i % G, Math.floor(i / G)) ? 1 : 0));
const sum = (v: Uint8Array): number => v.reduce((a, b) => a + b, 0);

/** Somebody who sways, and lifts an arm for a while. */
const swaying = (f: number): Uint8Array => {
  const off = Math.round(8 * Math.sin(f / 5));
  return cellsWhere(
    (x, y) =>
      (y >= 20 && y < 90 && x >= 15 + off && x < 75 + off) ||
      (f > 20 && f < 40 && x === 80 && y >= 5 && y < 20),
  );
};

describe('the solver', () => {
  /** The self-test of the reference solver. */
  it('uses every cell of the user exactly once, for 60 frames of moving', () => {
    const random = dice();
    const solver = new RemixSolver(G);
    const { order } = placesFor(
      cellsWhere((x, y) => Math.hypot(x - 48, y - 48) < 30),
      G,
    );
    const colours = Float32Array.from({ length: N * 3 }, (_, i) => (i % 3 ? 0 : random()));
    const picture = Float32Array.from({ length: N * 3 }, (_, i) =>
      i % 3 ? 0 : 0.5 + 0.5 * Math.sin(((i / 3) % G) / 8) * Math.cos(Math.floor(i / 3 / G) / 8),
    );
    solver.setInputs(colours, picture, new Float32Array(N).fill(1));
    const first = swaying(0);
    solver.seed(first, firstCells(order, sum(first), N));
    expect(solver.isComplete(first)).toBe(true);
    const before = solver.total();
    for (let round = 0; round < 316; round++)
      solver.refine(20_000, Math.max(2, Math.round(48 * 0.99 ** round)));
    expect(solver.isComplete(first)).toBe(true);
    expect(solver.total()).toBeLessThan(before * 0.45);
    for (let f = 1; f <= 60; f++) {
      const person = swaying(f);
      const portrait = firstCells(order, sum(person), N);
      solver.update(person, portrait);
      solver.refine(20_000, [48, 24, 12, 6][f % 4]!, 0.004);
      expect(solver.isComplete(person), `frame ${f}`).toBe(true);
      expect(solver.from.every((s, d) => s >= 0 === portrait[d]! > 0)).toBe(true);
    }
  }, 20_000);

  it('gives exactly what the reference solver gives', () => {
    const random = dice(3);
    const solver = new RemixSolver(8, 0.3, 5);
    const numbers = (): Float32Array => Float32Array.from({ length: 192 }, random);
    solver.setInputs(numbers(), numbers(), new Float32Array(64).fill(1));
    const all = new Uint8Array(64).fill(1);
    solver.seed(all, all);
    solver.refine(5000, 4, 0.004);
    expect([...solver.from.slice(0, 16)]).toEqual(REFERENCE);
  });

  it('refuses unequal numbers of cells and places', () => {
    const solver = new RemixSolver(G);
    const person = swaying(0);
    solver.setInputs(new Float32Array(N * 3), new Float32Array(N * 3), new Float32Array(N));
    expect(() => solver.seed(person, new Uint8Array(N))).toThrow();
    expect(() => firstCells([1, 2], 3, N)).toThrow();
  });
});

describe('the picture', () => {
  it('is measured in OKLab', () => {
    const [l, a, b] = oklab(new Uint8Array([255, 0, 0, 255]));
    expect([l, a, b].map((v) => Math.round(v! * 1000))).toEqual([628, 225, 126]);
    const grey = oklab(new Uint8Array([255, 255, 255, 255, 0, 0, 0, 255]));
    expect([...grey].map((v) => Math.round(v * 1000) + 0)).toEqual([1000, 0, 0, 0, 0, 0]);
  });

  it('is filled from its middle to its edge, and then around it', () => {
    const shape = cellsWhere((x, y) => Math.hypot(x - 40, y - 50) < 20);
    const { order, cells } = placesFor(shape, G);
    expect(cells).toBe(sum(shape));
    expect(new Set(order).size).toBe(N);
    expect([...order.slice(0, cells)].every((i) => shape[i])).toBe(true);
    const far = (i: number): number => Math.hypot((i % G) - 40, Math.floor(i / G) - 50);
    expect(far(order[0]!)).toBeLessThan(2);
    expect(far(order[cells + 20]!)).toBeLessThan(22);
    expect(far(order[N - 1]!)).toBeGreaterThan(65);
  });

  it('gets as many cells as the user has, and stands where it should', () => {
    const portrait = oval();
    expect(portrait.box.map((v) => Math.round(v * 128))).toEqual([17, 5, 112, 124]);
    for (const n of [1500, 3000, 4400]) {
      const { cells, order } = guideOf({ portrait, at: [50, 88] }, G, n);
      expect(Math.abs(cells - n) / n, String(n)).toBeLessThan(0.03);
      const inside = [...order.slice(0, cells)];
      expect(Math.max(...inside.map((i) => Math.floor(i / G)))).toBeCloseTo(87, -0.5);
      expect(inside.reduce((sum_, i) => sum_ + (i % G), 0) / cells).toBeCloseTo(49.5, 0);
    }
    // Hardly anybody there: it must not take longer.
    const start = performance.now();
    expect(guideOf({ portrait, at: [50, 88] }, G, 0).order.length).toBe(G * G);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(() => measured(2, new Uint8Array(16))).toThrow();
  });

  it('takes on the lightness of the user, in the same order', () => {
    const random = dice();
    const shape = cellsWhere((x, y) => x < 40 && y < 40);
    const guide = guideFrom(shape, (x, y) => [x / 40, 0.2, y / 40]);
    const person = cellsWhere((x, y) => x >= 50 && y >= 50);
    const n = sum(person);
    const dark = Float32Array.from({ length: N * 3 }, (_, i) => (i % 3 ? 0.01 : 0.1 + 0.2 * random()));
    const out = inRangeOf(guide, dark, person, n);
    const seen = [...guide.order.slice(0, guide.cells)];
    const light = seen.map((d) => out[3 * d]!);
    expect(Math.min(...light)).toBeGreaterThan(0.099);
    expect(Math.max(...light)).toBeLessThan(0.301);
    for (const [p, q] of seen.map((d, i) => [d, seen[i + 1] ?? d] as const))
      if (guide.colours[3 * p]! < guide.colours[3 * q]!) expect(out[3 * p]!).toBeLessThanOrEqual(out[3 * q]!);
    // Their colours are pale, so those of the picture get pale too.
    expect(Math.max(...seen.map((d) => Math.abs(out[3 * d + 1]!)))).toBeLessThan(0.05);
  });
});

function guideFrom(shape: Uint8Array, colour: (x: number, y: number) => number[]): Guide {
  return {
    colours: Float32Array.from({ length: N * 3 }, (_, i) => {
      const cell = Math.floor(i / 3);
      return colour(cell % G, Math.floor(cell / G))[i % 3]!;
    }),
    weight: Float32Array.from(shape, (v) => (v ? 1 : 0.02)),
    ...placesFor(shape, G),
  };
}

/** An oval with waves of light and dark, on 128 x 128 pixels. */
function oval(): Placed['portrait'] {
  const out = new Uint8Array(128 * 128 * 4);
  for (let i = 0; i < 128 * 128; i++) {
    const [x, y] = [i % 128, Math.floor(i / 128)];
    const v = 128 + 100 * Math.sin(x / 12) * Math.cos(y / 9);
    out.set([v, v, v, Math.hypot(x - 64, (y - 64) * 0.8) < 48 ? 255 : 0], i * 4);
  }
  return measured(128, out);
}

describe('from frame to frame', () => {
  const place: Placed = { portrait: oval(), at: [48, 84] };
  /** The pattern stays on the body, as it does on the grid, with some noise of the camera. */
  const frame = (person: Uint8Array, random: () => number): RemixAsk['cells'] => {
    const out = new Uint8Array(N * 4);
    for (let i = 0; i < N; i++) {
      const v = 60 + ((i * 7919) % 140) + 4 * random();
      out.set([v, v * 0.9, v * 0.8, person[i] ? 255 : 0], i * 4);
    }
    return out;
  };
  const ask = (cells: RemixAsk['cells'], more: Partial<RemixAsk> = {}): RemixAsk => ({
    key: 1,
    size: G,
    cells,
    place: null,
    fresh: false,
    nearness: 0.3,
    ms: 1000,
    polish: true,
    levels: 'off',
    eyes: false,
    ...more,
  });
  const valid = (from: Uint16Array, person: Uint8Array): boolean => {
    const used = [...from].filter((s) => s !== UNUSED);
    return used.length === sum(person) && new Set(used).size === used.length && used.every((s) => person[s]);
  };

  it('settles, stays complete, and hardly changes while the user sits still', () => {
    const random = dice();
    const session = new RemixSession();
    const still = swaying(0);
    let answer = session.next(ask(frame(still, random), { place, fresh: true }));
    for (let i = 0; i < 40 && !answer.settled; i++) answer = session.next(ask(frame(still, random)));
    expect(answer.settled).toBe(true);
    // The first moments still gain a little.
    for (let f = 0; f < 30; f++) answer = session.next(ask(frame(still, random)));
    let most = 0;
    for (let f = 0; f < 45; f++) {
      const before = answer.from;
      answer = session.next(ask(frame(still, random)));
      expect(valid(answer.from, still)).toBe(true);
      most = Math.max(most, answer.from.filter((s, d) => s !== before[d]).length / sum(still));
    }
    expect(most).toBeLessThan(0.04);
  }, 20_000);

  it('answers in the time it is given, and copes with nobody being there', () => {
    const random = dice();
    let clock = 0;
    const session = new RemixSession(() => (clock += 1));
    const person = swaying(3);
    const first = session.next(ask(frame(person, random), { place, fresh: true, ms: 6 }));
    expect(first.settled).toBe(false);
    expect(valid(first.from, person)).toBe(true);
    const nobody = session.next(ask(frame(new Uint8Array(N), random)));
    expect(nobody.from.every((s) => s === UNUSED)).toBe(true);
    const back = session.next(ask(frame(person, random)));
    expect(valid(back.from, person)).toBe(true);
    expect(() => session.next(ask(new Uint8Array(16)))).toThrow();
    expect(() => new RemixSession().next(ask(frame(person, random)))).toThrow();
  });
});

describe('the grid on the body', () => {
  const landmarks = (points: Record<number, [number, number]>): PosePoint[] =>
    Array.from({ length: 33 }, (_, i) => ({
      x: points[i]?.[0] ?? 0,
      y: points[i]?.[1] ?? 0,
      visible: points[i] ? 1 : 0,
    }));
  const mask = (inside: (x: number, y: number) => boolean): Mask => ({
    data: Uint8Array.from({ length: 256 * 144 }, (_, i) => (inside(i % 256, Math.floor(i / 256)) ? 255 : 0)),
    width: 256,
    height: 144,
    coverage: 0.3,
    motion: 0,
    left: 0,
    right: 1,
    head: null,
  });

  it('moves, grows and leans with the shoulders', () => {
    const upright = bodyOf(landmarks({ 0: [0.5, 0.3], 11: [0.6, 0.6], 12: [0.4, 0.6] }), 2)!;
    expect(upright).toMatchObject({ x: 1, y: 0.6, tilt: 0 });
    expect(upright.scale).toBeCloseTo(0.4);
    // The same with the back to the camera.
    expect(bodyOf(landmarks({ 0: [0.5, 0.3], 12: [0.6, 0.6], 11: [0.4, 0.6] }), 2)).toEqual(upright);
    const leaning = bodyOf(landmarks({ 0: [0.5, 0.3], 11: [0.6, 0.7], 12: [0.4, 0.5] }), 2)!;
    expect(leaning.tilt).toBeCloseTo(Math.atan2(0.2, 0.4));
    const [x, y] = toBody(leaning, [leaning.x + 0.4, leaning.y + 0.2]);
    expect(y).toBeCloseTo(0);
    expect(x).toBeCloseTo(Math.hypot(0.4, 0.2) / leaning.scale);
    // Seen from the side, the shoulders are narrow but the user is not smaller.
    const side = bodyOf(landmarks({ 0: [0.5, 0.3], 11: [0.52, 0.6], 12: [0.48, 0.6] }), 2)!;
    expect(side.scale).toBeGreaterThan(upright.scale * 0.7);
    expect(bodyOf(landmarks({ 0: [0.5, 0.3], 11: [0.6, 0.6] }), 2)).toBeNull();
    expect(bodyOf(null, 2)).toBeNull();
  });

  it('takes the one whose face it is, among several people', () => {
    const two = mask((x, y) => (x > 20 && x < 100 && y > 40) || (x > 180 && x < 220 && y > 60));
    expect(theUser(two, []).outline.box[0]).toBeCloseTo(21 / 144);
    const right = theUser(two, [[200 / 256, 80 / 144]]);
    expect(right.others).toBe(true);
    expect(right.outline.box[0]).toBeCloseTo(181 / 144);
    const at = (x: number): number[] => [
      ...right.data.subarray((100 * 256 + x) * 2, (100 * 256 + x) * 2 + 2),
    ];
    expect([at(50), at(200), at(150)]).toEqual([
      [0, 255],
      [255, 0],
      [0, 0],
    ]);
    const alone = mask((x, y) => x > 20 && x < 100 && y > 40);
    expect(theUser(alone, []).others).toBe(false);
    // A hand beside them is theirs, but does not make them larger.
    const waving = theUser(
      mask((x, y) => (x > 20 && x < 100 && y > 40) || (x > 180 && x < 200 && y > 50 && y < 80)),
      [],
    );
    expect(waving.others).toBe(false);
    expect(waving.outline).toEqual(theUser(alone, []).outline);
    expect(waving.data[(60 * 256 + 190) * 2]).toBe(255);
    expect(
      theUser(
        mask(() => false),
        [],
      ).outline.area,
    ).toBe(0);
  });

  it('is large enough for the user and the portrait', () => {
    const portrait = oval();
    const { outline } = theUser(
      mask((x, y) => x > 90 && x < 170 && y > 40),
      [],
    );
    const body = { x: 0.9, y: 0.6, scale: 0.4, tilt: 0.1 };
    const { grid, at } = layout(portrait, body, outline);
    expect(grid.side * body.scale).toBeGreaterThan(outline.box[3] - outline.box[1]);
    expect(at[0]).toBeGreaterThan(20);
    expect(at[0]).toBeLessThan(76);
    expect(at[1]).toBeGreaterThan(48);
    expect(at[1]).toBeLessThan(96);
  });
});

describe('changing partners', () => {
  it('fades from the old to the new, and counts the changes', () => {
    const links = new Links(4);
    expect(links.set(Uint16Array.from([1, 2, 300, UNUSED]), true)).toBe(3);
    links.pass(0);
    expect([...links.blend]).toEqual([255, 255, 255, 255]);
    expect([...links.pixels.slice(8, 10)]).toEqual([300 & 255, 1]);
    expect(links.set(Uint16Array.from([1, 3, 300, UNUSED]))).toBe(1);
    links.pass(0.05);
    expect([...links.pixels.slice(4, 8)]).toEqual([3, 0, 2, 0]);
    expect(links.blend[1]).toBe(127);
    links.pass(0.05);
    expect(links.blend[1]).toBe(255);
    expect(links.pass(0.05)).toBe(false);
  });
});

describe('switching off', () => {
  it('goes on until the pixels are home, unless something else takes the place of the user', () => {
    let now = 1000;
    const exit = new Exit(() => now);
    const list = (on: boolean, still = true): Active[] => {
      const all: Active[] = [{ id: 'rain', params: {}, starts: 0 }];
      if (on) all.push({ id: 'remix', params: {}, starts: 0 });
      exit.extend(all, still);
      return all.filter((e) => e.id === 'remix');
    };
    expect(list(false)).toEqual([]);
    expect(list(true)).toMatchObject([{ params: {} }]);
    const leaving = [{ id: 'remix', params: { leaving: true }, starts: 0 }];
    expect(list(false)).toEqual(leaving);
    now += 2 * FLY_S * 1000 - 1;
    expect(list(false)).toEqual(leaving);
    now += 2;
    expect(list(false)).toEqual([]);
    // On again in the middle of it, and then vanished.
    list(true);
    expect(list(false)).toEqual(leaving);
    expect(list(true)).toEqual([{ id: 'remix', params: {}, starts: 0 }]);
    expect(list(false, false)).toEqual([]);
    expect(list(false)).toEqual([]);
  });
});

describe('following the body', () => {
  /** A head and shoulders, as mask and as landmarks: moved, larger and turned. */
  interface Seen {
    x: number;
    y: number;
    scale: number;
    tilt: number;
  }
  const at = (t: number): Seen => ({
    x: 0.9 + 0.2 * Math.sin(t * 2),
    y: 0.65 + 0.03 * Math.sin(t * 3),
    scale: 0.4 * (1 + 0.1 * Math.sin(t)),
    tilt: 0.2 * Math.sin(t * 2.5),
  });
  const maskAt = (b: Seen, arm = false): Uint8Array => {
    const out = new Uint8Array(256 * 144 * 2);
    for (let i = 0; i < 256 * 144; i++) {
      const [x, y] = toBody(b, [((i % 256) + 0.5) / 144, (Math.floor(i / 256) + 0.5) / 144]);
      const head = Math.hypot(x * 1.3, y + 0.8) - 0.45;
      const chest = Math.max(Math.abs(x) - 0.65, -y - 0.12);
      const raised = arm ? Math.max(Math.abs(x - 1) - 0.12, Math.abs(y + 0.4) - 0.6) : 1;
      out[i * 2] = 255 * Math.min(1, Math.max(0, 0.5 - Math.min(head, chest, raised) * b.scale * 72));
    }
    return out;
  };
  const poseAt = (b: Seen, off = 0): PosePoint[] => {
    const point = (x: number, y: number): PosePoint => {
      const [c, s] = [Math.cos(b.tilt) * b.scale, Math.sin(b.tilt) * b.scale];
      return { x: (b.x + x * c - y * s + off) / (16 / 9), y: b.y + x * s + y * c, visible: 1 };
    };
    return Array.from({ length: 33 }, (_, i) =>
      i === 0 ? point(0, -0.7) : i === 11 ? point(0.5, 0) : i === 12 ? point(-0.5, 0) : point(0, 0),
    );
  };
  const outline: Outline = { area: 0.4, middle: [0.9, 0.6], box: [0, 0, 1, 1] };
  const follow = (
    tracker: Tracker,
    seconds: number,
    pose: (t: number) => PosePoint[] | null,
    arm: (t: number) => boolean = () => false,
  ): number => {
    let worst = 0;
    for (let i = 0; i < seconds * 30; i++) {
      const [t, b] = [i / 30, at(i / 30)];
      const mask = { data: maskAt(b, arm(t)), width: 256, height: 144 };
      const body = tracker.next(mask, outline, pose(t), 16 / 9, 1 / 30)!;
      worst = Math.max(worst, Math.hypot(body.x - b.x, body.y - b.y), Math.abs(body.tilt - b.tilt) * b.scale);
    }
    return worst;
  };

  it('goes with the outline, though the landmarks are late and tremble', () => {
    // One cell of the grid is about 0.015 of the height of the picture.
    const tremble = (t: number): number => 0.01 * Math.sin(t * 77);
    const late = (t: number): PosePoint[] =>
      poseAt(at(Math.max(0, Math.floor(t * 5) / 5 - 0.15)), tremble(t));
    expect(follow(new Tracker(), 4, late)).toBeLessThan(0.02);
    expect(follow(new Tracker(), 4, late, (t) => t % 1 > 0.5)).toBeLessThan(0.03);
    // Without any landmarks after the first.
    expect(follow(new Tracker(), 4, (t) => (t ? null : poseAt(at(0))))).toBeLessThan(0.02);
  });

  it('comes back to the landmarks after it got lost, and starts without them if they do not come', () => {
    const tracker = new Tracker();
    const still = at(0);
    const mask = { data: maskAt(still), width: 256, height: 144 };
    const next = (x: number): Body => tracker.next(mask, outline, poseAt({ ...still, x }), 16 / 9, 1 / 30)!;
    next(0.9);
    let body = next(1.3);
    for (let i = 0; i < 45; i++) body = next(1.3);
    expect(Math.abs(body.x - 1.3)).toBeLessThan(0.1);

    const other = new Tracker();
    let first: Body | null = null;
    let frames = 0;
    while (!first && frames++ < 200) first = other.next(mask, outline, null, 16 / 9, 1 / 30);
    expect(frames).toBeCloseTo(90, -1);
    // The landmarks measure in another way, which must not make it jump.
    for (let i = 0; i < 60; i++) other.next(mask, outline, poseAt(still), 16 / 9, 1 / 30);
    expect(other.body!.x).toBeCloseTo(first!.x, 2);
    expect(other.body!.scale / first!.scale).toBeCloseTo(1, 1);
  });

  it('forgets an absent user, and finds them at another place', () => {
    const tracker = new Tracker();
    const there = (x: number): Body | null =>
      tracker.next(
        { data: maskAt({ ...at(0), x }), width: 256, height: 144 },
        outline,
        poseAt({ ...at(0), x }),
        16 / 9,
        1 / 30,
      );
    there(0.5);
    tracker.lose();
    expect(tracker.body).toBeNull();
    expect(there(1.3)!.x).toBeCloseTo(1.3);
  });
});

describe('another size of the user', () => {
  it('is taken on after a second, over half a second, and only if it lasts', () => {
    let now = 0;
    const session = new RemixSession(() => now);
    const place: Placed = { portrait: oval(), at: [48, 88] };
    const ask = (height: number, first = false): number => {
      now += 33;
      const shape = cellsWhere((x, y) => Math.abs(x - 48) < 30 && y < 88 && y >= 88 - height);
      const cells = new Uint8Array(G * G * 4);
      shape.forEach((v, i) => cells.set([i % 251, i % 241, i % 239, v ? 255 : 0], i * 4));
      const a = session.next({ key: 1, size: G, cells, place: first ? place : null, fresh: first, nearness: 0.3, ms: 5, polish: true, levels: 'off', eyes: false }); // prettier-ignore
      // The top of the portrait, where only it can be.
      const top = a.from.findIndex((s) => s !== UNUSED);
      return Math.floor(top / G);
    };
    const small = ask(40, true);
    for (let i = 0; i < 20; i++) ask(40);
    // An arm for half a second.
    for (let i = 0; i < 15; i++) ask(60);
    for (let i = 0; i < 40; i++) ask(40);
    expect(ask(40)).toBe(small);
    for (let i = 0; i < 70; i++) ask(60);
    const { cells } = guideOf(place, G, 59 * 60);
    expect(Math.abs(cells / (59 * 60) - 1)).toBeLessThan(0.05);
    expect(ask(60)).toBeLessThan(small - 5);
  }, 20_000);
});
