import type { Point, Point3 } from '../shared/ml-protocol';
import { distance, handSize } from './hands';

/** One hand as the model sees it: in the picture, and in space, in metres. */
export interface SeenHand {
  points: Point[];
  world: Point3[];
}
/** `x` counts from the middle of the picture. Both are in heights of the picture. */
export interface Spot {
  x: number;
  y: number;
}
export interface InkSpot extends Spot {
  /** Width against the chosen one. */
  w: number;
}
interface Sample extends Spot {
  t: number;
  /** 0 = straight and pointing, 1 = clearly curled. An open hand counts as curled here. */
  c: number;
  /** Length of the finger against the palm. */
  length: number;
}

const DEGREES = 180 / Math.PI;
/** Sum of the bends at the two joints beyond the base of a finger. */
function bend(world: Point3[], base: number): number {
  const way = (i: number): number[] =>
    [0, 1, 2].map((k) => (world[base + i + 1]?.[k] ?? 0) - (world[base + i]?.[k] ?? 0));
  const angle = (a: number[], b: number[]): number => {
    const size = Math.hypot(...a) * Math.hypot(...b);
    if (!size) return 0;
    return (
      Math.acos(Math.max(-1, Math.min(1, a.reduce((s, v, i) => s + v * (b[i] ?? 0), 0) / size))) * DEGREES
    );
  };
  return angle(way(0), way(1)) + angle(way(1), way(2));
}
/** Below this the middle, ring or little finger counts as stretched. */
const OUT = 60;
const othersOut = (world: Point3[]): number => [9, 13, 17].filter((base) => bend(world, base) < OUT).length;

/** Of the index finger, from its base to its tip, against the palm: the same near the camera and far away. */
const fingerLength = (points: Point[], aspect: number): number =>
  distance(points[5], points[8], aspect) / Math.max(1e-6, distance(points[0], points[5], aspect));

/**
 * How curled the index finger is. Long and straight in the picture, it writes, whatever the depth says. If
 * it looks short, the depth decides whether it is curled or points at the camera. `full` is the longest it
 * has looked lately.
 */
export function curled({ points, world }: SeenHand, aspect: number, full: number): number {
  const way = [5, 6, 7].reduce((s, i) => s + distance(points[i], points[i + 1], aspect), 0);
  const straight = way ? distance(points[5], points[8], aspect) / way : 0;
  const flat = (0.92 - straight) / 0.12;
  const shorter = full ? (0.94 - fingerLength(points, aspect) / full) / 0.2 : 0;
  const deep = (bend(world, 5) - 55) / 40;
  return Math.max(0, Math.min(1, Math.max(flat, Math.min(deep, shorter))));
}
/** The gap between thumb and index finger: 0 = closed, 1 = open. */
function parted({ points }: SeenHand, aspect: number): number {
  const gap = distance(points[4], points[8], aspect) / Math.max(1e-6, handSize(points, aspect));
  return Math.max(0, Math.min(1, (gap - 0.22) / 0.25));
}

/** Pen down below the first, up above the second, each for two answers in a row. */
const DOWN = 0.3;
const UP = 0.6;
/** And at least this long, since one or two odd answers are mistakes. The model takes more hands for open. */
const LIFT_S = { curled: 0.05, open: 0.18 };
/** A tip that jumps further or faster belongs to another hand. In heights of the picture. */
const JUMP = 0.12;
const FASTEST = 6;
const FURTHEST = 0.5;
/** Two looks further apart than this do not start a line together. */
const APART_S = 0.15;
/** A hand that is lost for longer has gone. */
const LOST_S = 0.4;
/** The longest look of the finger is forgotten slowly, for a hand that turns. */
const FORGET_PER_S = 0.887;
const WAITING = 4;

/**
 * The pen of air drawing. A straight index finger writes and a curled one does not. With `pinch`, thumb and
 * index finger write while they touch.
 */
export class Pen {
  private line: Sample[] | null = null;
  private waiting: Sample[] = [];
  private streak = 0;
  private doubt: { since: number; count: number; open: boolean } | null = null;
  private full = 0;
  private at = 0;

  /** The line being written, as it would be if it ended now. */
  get now(): Sample[] {
    return this.line ? trimmed(this.line) : [];
  }
  /** Whether a finger points, even if it has not written yet. */
  get down(): boolean {
    return this.line !== null;
  }

  /** `t` in seconds: when the frame was taken. Returns a line that has just ended. */
  next(hands: SeenHand[], aspect: number, t: number, pinch = false): Sample[] | null {
    const dt = Math.min(1, Math.max(0, t - this.at));
    this.at = t;
    const last = this.line?.at(-1);
    const seen = hands
      .map((hand) => ({ hand, spot: tip(hand, aspect, pinch) }))
      .sort((a, b) => (last ? apart(a.spot, last) - apart(b.spot, last) : 0))[0];
    if (!seen) return last && t - last.t > LOST_S ? this.end() : null;
    const { hand, spot } = seen;
    const length = fingerLength(hand.points, aspect);
    this.full = Math.max(length, this.full * FORGET_PER_S ** dt);
    const open = !pinch && othersOut(hand.world) >= 2;
    const c = pinch ? parted(hand, aspect) : curled(hand, aspect, this.full);
    const sample: Sample = { ...spot, t, c: open ? 1 : c, length: pinch ? 1 : length };
    if (this.line && last) {
      if (jumped(last, sample)) return this.end();
      this.line.push(sample);
      if (sample.c <= UP) this.doubt = null;
      else {
        this.doubt ??= { since: t, count: 0, open };
        this.doubt.count++;
        this.doubt.open &&= open;
        if (this.doubt.count >= 2 && t - this.doubt.since >= LIFT_S[this.doubt.open ? 'open' : 'curled'])
          return this.end();
      }
      return null;
    }
    if (sample.c >= DOWN) {
      this.waiting = [];
      this.streak = 0;
      return null;
    }
    // Two hands far apart in the picture are not one that writes.
    const before = this.waiting.at(-1);
    if (before && (jumped(before, sample) || t - before.t > APART_S)) {
      this.waiting = [];
      this.streak = 0;
    }
    this.waiting = [...this.waiting.slice(1 - WAITING), sample];
    if (++this.streak >= 2) {
      this.line = this.waiting;
      this.waiting = [];
      this.doubt = null;
    }
    return null;
  }

  /** Ends the line. Null if nothing is left of it. */
  end(): Sample[] | null {
    const { line } = this;
    this.line = this.doubt = null;
    this.waiting = [];
    this.streak = 0;
    if (!line) return null;
    const rest = trimmed(line);
    return rest.length < 3 || lengthOf(rest) < NOISE ? null : rest;
  }
}

const apart = (a: Spot, b: Spot): number => Math.hypot(a.x - b.x, a.y - b.y);
const jumped = (a: Sample, b: Sample): boolean =>
  apart(a, b) > Math.min(FURTHEST, Math.max(JUMP, (b.t - a.t) * FASTEST));
function tip({ points }: SeenHand, aspect: number, pinch: boolean): Spot {
  const [thumb = [0, 0], index = [0, 0]] = [points[4], points[8]];
  const [x, y]: Point = pinch ? [(thumb[0] + index[0]) / 2, (thumb[1] + index[1]) / 2] : index;
  return { x: (x - 0.5) * aspect, y };
}
export const lengthOf = (line: readonly Spot[]): number =>
  line.reduce((s, p, i) => s + (i ? apart(p, line[i - 1] as Spot) : 0), 0);

/** Lines shorter than this are the finger touching down by mistake. */
const NOISE = 0.012;
const CURLING = 0.05;
/** Shorter than this share of its length around that time, the finger is on its way. */
const STRETCHED = 0.93;
const SETTLE_S = 0.3;

/** Leaves out both ends, where the tip moved only because the finger was straightening or curling. */
function trimmed(line: Sample[]): Sample[] {
  let from = 0;
  let to = line.length;
  const at = (i: number): Sample => line[i] as Sample;
  while (to > 1 && at(to - 1).c > CURLING) to--;
  while (from < to - 1 && at(from).c > CURLING) from++;
  const longest = (i: number, step: 1 | -1): number => {
    let most = 0;
    for (let k = i; k >= from && k < to && Math.abs(at(k).t - at(i).t) < SETTLE_S; k += step)
      most = Math.max(most, at(k).length);
    return most * STRETCHED;
  };
  while (from < to - 1 && at(from).length < longest(from, 1)) from++;
  while (to > from + 1 && at(to - 1).length < longest(to - 1, -1)) to--;
  return line.slice(from, to);
}

/** Below the first speed the hand trembles more than it writes; above the second the points are true. */
const SLOW = 0.15;
const FAST = 0.5;
/** Width by speed: full at rest, and this much narrower for every height per second. */
const THINNER = 0.35;
const THINNEST = 0.45;
const WIDEST = 1.25;

/** Smooths slow parts, and gives each point its width. */
export function steadied(line: readonly (Spot & { t: number })[], bySpeed: boolean): InkSpot[] {
  let wide = 0;
  return line.map((p, i) => {
    const near = line.slice(Math.max(0, i - 1), i + 2);
    const [first, last] = [near[0] ?? p, near.at(-1) ?? p];
    const speed = apart(first, last) / Math.max(1e-3, last.t - first.t);
    const w = bySpeed ? Math.max(THINNEST, WIDEST - speed * THINNER) : 1;
    wide = i ? wide + (w - wide) * 0.4 : w;
    if (i === 0 || i === line.length - 1) return { x: p.x, y: p.y, w: wide };
    const k = Math.min(1, Math.max(0, (speed - SLOW) / (FAST - SLOW)));
    const mean = (of: 'x' | 'y'): number => near.reduce((s, q) => s + q[of], 0) / near.length;
    const [x, y] = [mean('x'), mean('y')];
    return { x: x + (p.x - x) * k, y: y + (p.y - y) * k, w: wide };
  });
}

/** Distance between the points of a finished curve, in heights of the picture. */
const STEP = 0.005;
/** A curve through all points (centripetal Catmull-Rom), which has no loops where they lie unevenly. */
export function curve(line: readonly InkSpot[], step = STEP): InkSpot[] {
  const p = line.filter((s, i) => !i || apart(s, line[i - 1] as Spot) > 1e-5);
  const end = p.at(-1);
  if (p.length < 3 || !end) return p;
  const beyond = (a: InkSpot, b: InkSpot): InkSpot => ({ x: 2 * a.x - b.x, y: 2 * a.y - b.y, w: a.w });
  const knot = (a: Spot, b: Spot): number => Math.max(1e-6, Math.sqrt(apart(a, b)));
  const out: InkSpot[] = [];
  for (let i = 0; i + 1 < p.length; i++) {
    const [b, c] = [p[i], p[i + 1]] as [InkSpot, InkSpot];
    const [a, d] = [p[i - 1] ?? beyond(b, c), p[i + 2] ?? beyond(c, b)];
    const t1 = knot(a, b);
    const t2 = t1 + knot(b, c);
    const t3 = t2 + knot(c, d);
    const n = Math.max(1, Math.ceil(apart(b, c) / step));
    for (let k = 0; k < n; k++) {
      const t = t1 + ((t2 - t1) * k) / n;
      const mix = (u: InkSpot, v: InkSpot, from: number, to: number): InkSpot => {
        const m = (t - from) / (to - from);
        return { x: u.x + (v.x - u.x) * m, y: u.y + (v.y - u.y) * m, w: u.w + (v.w - u.w) * m };
      };
      const [ab, bc, cd] = [mix(a, b, 0, t1), mix(b, c, t1, t2), mix(c, d, t2, t3)];
      const at = mix(mix(ab, bc, 0, t2), mix(bc, cd, t1, t3), t1, t2);
      out.push({ ...at, w: b.w + ((c.w - b.w) * k) / n });
    }
  }
  return [...out, end];
}
