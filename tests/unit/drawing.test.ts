import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { batches, Drawing, middleOf, PAUSE_S, pieces, type PenStyle } from '../../src/effects/drawing';
import { curled, curve, lengthOf, Pen, steadied, type SeenHand, type Spot } from '../../src/effects/pen';
import { recognise } from '../../src/effects/shapes';
import type { Point } from '../../src/shared/ml-protocol';
import { curl, fist, hand, point, seen } from '../hand-poses';
import { score, WRITTEN } from '../writing';

const ASPECT = 16 / 9;
const STEP = 1 / 30;
const plain: PenStyle = {
  colour: '#22d3ee',
  width: 8 / 720,
  bySpeed: false,
  pinch: false,
  tidy: false,
  portal: false,
  readable: true,
};
const x = (u: number): number => (u - 0.5) * ASPECT;

/** Writes from left to right for 2 s, at 0.4; `at` gives the hands of each frame. */
function stroke(at: (i: number, tip: Point) => Point[][]): (readonly Spot[])[] {
  const pen = new Pen();
  const lines: (readonly Spot[])[] = [];
  for (let i = 0; i < 60; i++) {
    const ended = pen.next(at(i, [0.2 + 0.01 * i, 0.4]).map(seen), ASPECT, i * STEP);
    if (ended) lines.push(ended);
  }
  const last = pen.end();
  return last ? [...lines, last] : lines;
}
const ends = (line: readonly Spot[] | undefined): [number, number] => [line!.at(0)!.x, line!.at(-1)!.x];

describe('pen', () => {
  it('draws one line through frames without a hand, or with an odd one', () => {
    for (const lines of [
      stroke((i, tip) => (i % 20 > 5 ? [point(tip)] : [])),
      stroke((i, tip) => [i % 12 < 4 ? hand([tip[0], tip[1] + 0.24]) : point(tip)]),
      stroke((i, tip) => [i % 15 === 7 ? curl(tip, 0.8) : point(tip)]),
    ]) {
      expect(lines).toHaveLength(1);
      expect(ends(lines[0])[1]).toBeCloseTo(x(0.79));
    }
  });
  it('lifts when the hand opens or closes', () => {
    for (const pose of [hand, fist])
      expect(stroke((i, tip) => [i > 20 && i < 35 ? pose(tip) : point(tip)])).toHaveLength(2);
  });
  it('stops when the finger curls, without a hook at the end, and goes on when it is straight again', () => {
    const bend = (i: number): number => Math.min(1, Math.max(0, i < 30 ? (i - 20) / 6 : (40 - i) / 6)) * 0.85;
    const lines = stroke((i, tip) => [curl(tip, bend(i))]);
    expect(lines).toHaveLength(2);
    for (const p of lines.flat()) expect(p.y).toBeLessThan(0.425);
    expect(ends(lines[0])[1]).toBeGreaterThan(x(0.38));
    expect(ends(lines[1])[0] - ends(lines[0])[1]).toBeGreaterThan(0.2);
    expect(ends(lines[1])[1]).toBeCloseTo(x(0.79));
  });
  it('goes on when the finger turns towards the camera, which makes it look shorter', () => {
    const lines = stroke((i, tip) => {
      const p = point(tip);
      const y5 = p[5]![1];
      for (const j of [6, 7, 8]) p[j] = [p[j]![0], y5 + (p[j]![1] - y5) * (i > 25 ? 0.75 : 1)];
      return [p];
    });
    expect(lines).toHaveLength(1);
    expect(ends(lines[0])[1]).toBeCloseTo(x(0.79));
  });
  it('writes with small, tilted and shaking hands', () => {
    const tilt =
      (deg: number) =>
      (p: Point[], [tx, ty]: Point): Point[] => {
        const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
        return p.map(([px, py]) => {
          const [dx, dy] = [(px - tx) * ASPECT, py - ty];
          return [tx + (dx * c - dy * s) / ASPECT, ty + dx * s + dy * c];
        });
      };
    for (const deg of [-120, -60, 45, 90, 180])
      expect(
        stroke((_, tip) => [tilt(deg)(point(tip), tip)]),
        `${deg}`,
      ).toHaveLength(1);
    expect(stroke((_, tip) => [point(tip, 0.04)])).toHaveLength(1);
    let seed = 1;
    const shake = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.006;
    const shaky = stroke((_, tip) => [point(tip).map(([a, b]): Point => [a + shake(), b + shake()])]);
    expect(shaky).toHaveLength(1);
    // A slow hand trembles more than it writes, so the line is smoother than the tip.
    const slow = shaky[0]!.map((p, i) => ({ ...p, x: i * 0.002, t: i * STEP }));
    const rough = (l: readonly Spot[]): number =>
      l.slice(2).reduce((s, p, i) => s + Math.abs(p.y - 2 * l[i + 1]!.y + l[i]!.y), 0);
    expect(rough(steadied(slow, false))).toBeLessThan(rough(slow) * 0.6);
  });
  it('starts a new line after the hand was away or is suddenly elsewhere', () => {
    expect(stroke((i, tip) => (i > 15 && i < 45 ? [] : [point(tip)]))).toHaveLength(2);
    expect(stroke((i, tip) => [point(i < 30 ? tip : [tip[0], 0.75])])).toHaveLength(2);
  });
  it('does not join another hand, seen a moment before, to a line', () => {
    const pen = new Pen();
    pen.next([seen(point([0.6, 0.8]))], ASPECT, 0);
    for (let i = 0; i < 20; i++) pen.next([seen(point([0.2 + 0.01 * i, 0.4]))], ASPECT, 0.18 + i * STEP);
    expect(Math.max(...pen.end()!.map((p) => p.y))).toBeLessThan(0.41);
  });
  it('does not write with a hand that does not point', () => {
    for (const pose of [hand, fist]) expect(stroke((_, tip) => [pose(tip)])).toEqual([]);
    expect(stroke((i, tip) => (i % 9 ? [fist(tip)] : [point(tip)]))).toEqual([]);
  });
  it('writes with a pinch if asked to, and then not by pointing', () => {
    const pinched = (tip: Point): Point[] => {
      const p = hand(tip);
      p[4] = p[8] = tip;
      return p;
    };
    const write = (pose: (tip: Point) => Point[]): number => {
      const pen = new Pen();
      for (let i = 0; i < 30; i++) pen.next([seen(pose([0.2 + 0.01 * i, 0.4]))], ASPECT, i * STEP, true);
      return pen.end()?.length ?? 0;
    };
    expect(write(pinched)).toBe(30);
    expect(write(hand)).toBe(0);
  });

  const REAL = 'tests/fixtures/pointing.json';
  it.skipIf(!existsSync(REAL))('judges a real hand rightly, whichever way it points', () => {
    const frames = JSON.parse(readFileSync(REAL, 'utf8')) as Record<string, SeenHand[]>;
    // The length of this finger, upright and straight.
    const share = (name: string, test: (c: number) => boolean): number =>
      frames[name]!.filter((h) => test(curled(h, ASPECT, 0.92))).length / frames[name]!.length;
    expect(share('up', (c) => c < 0.3)).toBeGreaterThan(0.9);
    for (const way of ['sideways', 'down'])
      expect(
        share(way, (c) => c < 0.3),
        way,
      ).toBe(1);
    for (const shut of ['hooked', 'fist'])
      expect(
        share(shut, (c) => c > 0.6),
        shut,
      ).toBe(1);
  });

  const VIDEO = 'tests/fixtures/writing.json';
  it.skipIf(!existsSync(VIDEO)).each([
    [30, 1],
    [15, 2],
  ])('writes what the finger in the video wrote, with %i answers a second', (_, every) => {
    const frames = JSON.parse(readFileSync(VIDEO, 'utf8')) as SeenHand[][];
    const d = new Drawing();
    frames.forEach((hands, i) => {
      if (i % every === 0) d.write(hands, ASPECT, i * STEP, plain);
    });
    d.write([], ASPECT, frames.length * STEP + 1, plain);
    const s = score(d.lines.map((l) => l.points));
    console.log(every, s);
    expect(s.lines).toBe(WRITTEN);
    expect(s.missing).toBeLessThan(0.04);
    expect(s.extra).toBeLessThan(0.01);
    expect(s.most).toBeLessThan(6);
  });
});

describe('drawing', () => {
  let t = 0;
  /** One line from left to right, `y` down the picture, and then a fist. */
  const write = (d: Drawing, y: number, style = plain, n = 20): void => {
    for (let i = 0; i < n; i++) d.write([seen(point([0.3 + 0.01 * i, y]))], ASPECT, (t += STEP), style);
    for (let i = 0; i < 5; i++) d.write([seen(fist([0.5, y]))], ASPECT, (t += STEP), style);
  };
  /** No hand is in view. */
  const idle = (d: Drawing, at: number, style = plain): void => d.write([], ASPECT, at, style);
  const heights = (d: Drawing): number[] => d.lines.map((l) => Math.round(l.points[0]!.y * 10));

  it('is not cut by an answer that comes late', () => {
    const d = new Drawing();
    for (let i = 0; i < 20; i++) {
      d.write([seen(point([0.3 + 0.01 * i, 0.3]))], ASPECT, (t += STEP), plain);
      if (i === 10) d.write([seen(point([0.8, 0.65]))], ASPECT, t - 1, plain);
    }
    for (let i = 0; i < 5; i++) d.write([seen(fist([0.5, 0.3]))], ASPECT, (t += STEP), plain);
    expect(heights(d)).toEqual([3]);
  });
  it('takes lines back one by one, and clearing too', () => {
    const d = new Drawing();
    write(d, 0.3);
    write(d, 0.5);
    expect(heights(d)).toEqual([3, 5]);
    expect(d.undo()).toBe(true);
    expect(heights(d)).toEqual([3]);
    d.clear();
    expect(d.lines).toEqual([]);
    expect(d.undo()).toBe(true);
    expect(heights(d)).toEqual([3]);
    expect([d.undo(), d.undo()]).toEqual([true, false]);
  });
  it('undo in the middle of a line takes back that line', () => {
    const d = new Drawing();
    write(d, 0.3);
    for (let i = 0; i < 9; i++) d.write([seen(point([0.3 + 0.01 * i, 0.6]))], ASPECT, (t += STEP), plain);
    expect(d.live).not.toBeNull();
    d.undo();
    expect(d.live).toBeNull();
    expect(heights(d)).toEqual([3]);
  });
  it('turns round for others after a pause, and back when the finger writes', () => {
    const turn = vi.fn();
    const d = new Drawing(turn);
    write(d, 0.3);
    idle(d, t + PAUSE_S - 0.5);
    expect(d.turned).toBe(false);
    idle(d, (t += PAUSE_S + 0.2));
    expect(d.turned).toBe(true);
    write(d, 0.5, plain, 3);
    expect(d.turned).toBe(false);
    expect(turn).toHaveBeenCalledTimes(2);
    idle(d, (t += 5));
    d.clear();
    idle(d, t);
    expect(d.turned).toBe(false);
    write(d, 0.5, { ...plain, readable: false });
    idle(d, t + 60, { ...plain, readable: false });
    expect(d.turned).toBe(false);
  });
  it('keeps each line in the colour and width it was written in, and no more than fits', () => {
    const d = new Drawing();
    write(d, 0.3);
    write(d, 0.4);
    write(d, 0.5, { ...plain, colour: '#ff0000' });
    expect(batches(d.lines).map((b) => b.length)).toEqual([2, 1]);
    const n = d.lines[0]!.points.length;
    expect(pieces([d.lines[0]!])).toHaveLength((n - 1) * 36);
    expect(middleOf(d.lines)).toBeCloseTo(x(0.395), 1);
    for (let i = 0; i < 450; i++) write(d, 0.6);
    expect(d.lines.reduce((s, l) => s + l.points.length, 0)).toBeLessThanOrEqual(20_000);
    expect(d.lines[0]!.points[0]!.y).toBeCloseTo(0.6);
  });
  it('makes quick strokes thinner if asked to', () => {
    const line = (speed: number): number => {
      const l = Array.from({ length: 20 }, (_, i) => ({ x: i * speed * STEP, y: 0, t: i * STEP }));
      return steadied(l, true)[10]!.w;
    };
    expect(line(0.1)).toBeGreaterThan(line(2) * 1.8);
  });
  it('bends through all points without loops', () => {
    const corner = [
      { x: 0, y: 0, w: 1 },
      { x: 0.2, y: 0, w: 1 },
      { x: 0.201, y: 0.01, w: 1 },
      { x: 0.2, y: 0.2, w: 1 },
    ];
    const c = curve(corner);
    expect(lengthOf(c)).toBeLessThan(lengthOf(corner) * 1.08);
    for (const p of corner)
      expect(Math.min(...c.map((q) => Math.hypot(p.x - q.x, p.y - q.y)))).toBeLessThan(1e-6);
  });
});

describe('shapes', () => {
  let seed = 7;
  const random = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
  /** As a hand draws it: through the corners, with a slow wobble. */
  const drawn = (corners: Point[], wobble = 0.006): Spot[] => {
    const [a, b, c] = [random() * 6, random() * 6, 9 + random() * 6];
    let way = 0;
    return corners.flatMap(([x0, y0], i) => {
      const [x1, y1] = corners[i + 1] ?? [x0, y0];
      const n = Math.max(1, Math.round(Math.hypot(x1 - x0, y1 - y0) / 0.01));
      return Array.from({ length: n }, (_, k) => {
        way += 0.01;
        return {
          x: x0 + ((x1 - x0) * k) / n + wobble * Math.sin(way * c + a),
          y: y0 + ((y1 - y0) * k) / n + wobble * Math.sin(way * c * 1.3 + b),
        };
      });
    });
  };
  const ring = (n: number, r: (i: number) => number, start = 0, x0 = 0, y0 = 0.5): Point[] =>
    Array.from({ length: n + 1 }, (_, i) => {
      const a = start + (i / n) * 2 * Math.PI;
      return [x0 + r(i % n) * Math.sin(a), y0 - r(i % n) * Math.cos(a)];
    });
  const heart: Point[] = Array.from({ length: 41 }, (_, i) => {
    const a = (i / 40) * 2 * Math.PI;
    return [
      0.012 * 16 * Math.sin(a) ** 3,
      0.5 - 0.012 * (13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a)),
    ];
  });
  const SHAPES: [string, Point[]][] = [
    ['circle', ring(40, () => 0.15)],
    ['circle', ring(40, () => 0.1, 2)],
    ['triangle', ring(3, () => 0.2)],
    ['triangle', ring(3, () => 0.2, 0.8)],
    [
      'box',
      [
        [-0.2, 0.3],
        [0.2, 0.3],
        [0.2, 0.55],
        [-0.2, 0.55],
        [-0.2, 0.3],
      ],
    ],
    ['box', ring(4, () => 0.2, 0.5)],
    ['star', ring(10, (i) => (i % 2 ? 0.084 : 0.2))],
    [
      'star',
      [0, 2, 4, 1, 3, 0].map((i): Point => [0.2 * Math.sin(i * 1.2566), 0.5 - 0.2 * Math.cos(i * 1.2566)]),
    ],
    ['heart', heart],
    [
      'line',
      [
        [-0.3, 0.4],
        [0.3, 0.55],
      ],
    ],
    [
      'arrow',
      [
        [-0.3, 0.5],
        [0.2, 0.5],
        [0.12, 0.44],
        [0.2, 0.5],
        [0.12, 0.56],
      ],
    ],
    [
      'arrow',
      [
        [0, 0.8],
        [0.1, 0.4],
        [0.02, 0.46],
        [0.1, 0.4],
        [0.15, 0.49],
      ],
    ],
  ];
  it.each(SHAPES)('knows a %s, forwards and backwards', (name, corners) => {
    for (let i = 0; i < 8; i++) {
      expect(recognise(drawn(corners))?.name).toBe(name);
      if (name !== 'arrow') expect(recognise(drawn([...corners].reverse()))?.name).toBe(name);
    }
  });
  it('says where a circle is, and how large', () => {
    const s = recognise(drawn(ring(40, () => 0.15, 0, 0.3, 0.4)));
    expect(s?.radius).toBeCloseTo(0.15, 1);
    expect(s?.middle.x).toBeCloseTo(0.3, 1);
  });
  it('leaves writing and scribbles alone', () => {
    const others: Point[][] = [
      // S, Z, 3, a spiral, a wave, half a circle, and a small o.
      Array.from({ length: 30 }, (_, i): Point => [0.12 * Math.sin(i / 4.6), 0.3 + i * 0.012]),
      [
        [0, 0.3],
        [0.25, 0.3],
        [0, 0.6],
        [0.25, 0.6],
      ],
      [
        [0, 0.3],
        [0.15, 0.36],
        [0.03, 0.45],
        [0.17, 0.53],
        [0, 0.6],
      ],
      Array.from({ length: 60 }, (_, i): Point => [
        i * 0.004 * Math.sin(i / 4),
        0.5 + i * 0.004 * Math.cos(i / 4),
      ]),
      Array.from({ length: 40 }, (_, i): Point => [i * 0.01, 0.5 + 0.08 * Math.sin(i / 3)]),
      ring(40, () => 0.15).slice(0, 21),
      ring(20, () => 0.04),
    ];
    others.forEach((o, i) => expect(recognise(drawn(o, 0.003))?.name, `number ${i}`).toBeUndefined());
  });
  it('replaces what was drawn only when that is switched on', () => {
    const d = new Drawing();
    const circle = vi.fn();
    const portal = new Drawing(undefined, circle);
    const [rough, tidy] = [new Drawing(), d];
    let t = 0;
    for (const { x: px, y } of drawn(ring(40, () => 0.15))) {
      t += STEP;
      const hands = [seen(point([px / ASPECT + 0.5, y]))];
      rough.write(hands, ASPECT, t, plain);
      tidy.write(hands, ASPECT, t, { ...plain, tidy: true });
      portal.write(hands, ASPECT, t, { ...plain, portal: true });
    }
    for (const x of [rough, tidy, portal])
      x.write([], ASPECT, t + 1, { ...plain, tidy: x === tidy, portal: x === portal });
    const off = (l: Drawing): number => {
      const p = l.lines[0]!.points;
      const r = p.map((q) => Math.hypot(q.x, q.y - 0.5));
      return Math.max(...r) - Math.min(...r);
    };
    expect(off(tidy)).toBeLessThan(0.01);
    expect(off(rough)).toBeGreaterThan(0.01);
    expect(circle).toHaveBeenCalledOnce();
    expect(portal.lines).toEqual([]);
  });
});
