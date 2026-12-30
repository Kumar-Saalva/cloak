import type { Point } from '../../shared/ml-protocol';
import type { PosePoint } from '../types';
import { bodyFromMask, bodyOf, headOf, toBody, type Body, type Outline } from './body';

/** A small picture with one number per pixel. */
interface Level {
  data: Float32Array;
  w: number;
  h: number;
}
/** How the outline moved: to the right and down in heights of the picture, larger (as a logarithm), turned. */
type Motion = [x: number, y: number, larger: number, turn: number];

const LEVELS = 3;
const ROUNDS = 6;
/** Smaller steps than this, in heights of the picture, are the end of the search. */
const FINE = 2e-4;
/** Differences above this, of 255, are something else than movement, such as an arm that appears. */
const ODD = 20;
/** What is followed. */
export interface Part {
  /** Where the landmarks say it is. */
  find(pose: readonly PosePoint[] | null, aspect: number): Body | null;
  /** And without any, from the outline of the user. */
  guess(outline: Outline): Body | null;
  /** Only what is this close to `up` above its middle counts, both in its own measure. */
  near: number;
  up: number;
}
/** The head and shoulders. */
export const UPPER_BODY: Part = { find: bodyOf, guess: bodyFromMask, near: 0.9, up: 0.45 };
/** The whole outline says nothing about where the head is. */
export const HEAD: Part = { find: headOf, guess: () => null, near: 1.1, up: 0.1 };

/** The mask of the user (the first of two values per pixel) at half its size, and smaller. */
export function levelsOf(mask: Uint8Array, width: number, height: number): Level[] {
  const [w, h] = [width >> 1, height >> 1];
  const first = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * width + x) * 4;
      const below = i + width * 2;
      first[y * w + x] = (mask[i]! + mask[i + 2]! + mask[below]! + mask[below + 2]!) / 4;
    }
  const out = [{ data: soft(first, w), w, h }];
  while (out.length < LEVELS) {
    const from = out[out.length - 1]!;
    const [hw, hh] = [from.w >> 1, from.h >> 1];
    const data = new Float32Array(hw * hh);
    for (let y = 0; y < hh; y++)
      for (let x = 0; x < hw; x++) {
        const i = 2 * y * from.w + 2 * x;
        const f = from.data;
        data[y * hw + x] = (f[i]! + f[i + 1]! + f[i + from.w]! + f[i + from.w + 1]!) / 4;
      }
    out.push({ data, w: hw, h: hh });
  }
  return out;
}

/** Slightly blurred, so that its edges have a slope to follow. */
function soft(a: Float32Array, w: number): Float32Array {
  const t = new Float32Array(a.length);
  const out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) {
    const x = i % w;
    t[i] = (a[x ? i - 1 : i]! + 2 * a[i]! + a[x < w - 1 ? i + 1 : i]!) / 4;
  }
  for (let i = 0; i < a.length; i++)
    out[i] = (t[i >= w ? i - w : i]! + 2 * t[i]! + t[i + w < a.length ? i + w : i]!) / 4;
  return out;
}

/** Finds how the head and shoulders of `body` moved between two masks (Lucas and Kanade, 1981). */
export function motionOf(before: Level[], now: Level[], body: Body, part = UPPER_BODY): Motion {
  let [mx, my, larger, turn]: Motion = [0, 0, 0, 0];
  for (let l = before.length - 1; l >= 0; l--) {
    const { data: a, w, h } = before[l]!;
    const b = now[l]!.data;
    for (let round = 0; round < ROUNDS; round++) {
      const sums = new Float64Array(16);
      const wrong = new Float64Array(4);
      const [c, s] = [Math.cos(turn) * Math.exp(larger), Math.sin(turn) * Math.exp(larger)];
      for (let y = 1; y < h - 1; y++)
        for (let x = 1; x < w - 1; x++) {
          const i = y * w + x;
          const gx = ((a[i + 1]! - a[i - 1]!) * h) / 2;
          const gy = ((a[i + w]! - a[i - w]!) * h) / 2;
          if (gx === 0 && gy === 0) continue;
          const [px, py] = [(x + 0.5) / h - body.x, (y + 0.5) / h - body.y];
          const u = (px * c - py * s + body.x + mx) * h - 0.5;
          const v = (px * s + py * c + body.y + my) * h - 0.5;
          if (!(u >= 0 && v >= 0 && u < w - 1 && v < h - 1)) continue;
          const [x0, y0] = [Math.floor(u), Math.floor(v)];
          const [fx, fy, k] = [u - x0, v - y0, y0 * w + x0];
          const there =
            (b[k]! * (1 - fx) + b[k + 1]! * fx) * (1 - fy) + (b[k + w]! * (1 - fx) + b[k + w + 1]! * fx) * fy;
          const off = there - a[i]!;
          const far = Math.hypot(px, (py + part.up * body.scale) * 0.8) / (part.near * body.scale);
          const weight = Math.min(1, ODD / Math.abs(off)) / (1 + far ** 6);
          const slope = [gx, gy, gx * px + gy * py, gy * px - gx * py];
          for (let m = 0; m < 4; m++) {
            wrong[m]! += weight * slope[m]! * off;
            for (let n = 0; n < 4; n++) sums[m * 4 + n]! += weight * slope[m]! * slope[n]!;
          }
        }
      const step = solved(sums, wrong);
      if (!step) break;
      mx -= step[0]!;
      my -= step[1]!;
      larger -= step[2]!;
      turn -= step[3]!;
      if (Math.hypot(step[0]!, step[1]!) < FINE) break;
    }
  }
  return [mx, my, larger, turn];
}

/** Four equations with four unknowns. Null when they do not say enough, as with an empty mask. */
function solved(sums: Float64Array, right: Float64Array): number[] | null {
  const rows = Array.from({ length: 4 }, (_, i) => {
    const row = [...sums.subarray(i * 4, i * 4 + 4), right[i]!];
    // Keeps it calm where hardly anything is known, such as the size when only one side is in view.
    row[i]! += row[i]! * 1e-3 + 1e-6;
    return row;
  });
  for (let i = 0; i < 4; i++) {
    let best = i;
    for (let r = i + 1; r < 4; r++) if (Math.abs(rows[r]![i]!) > Math.abs(rows[best]![i]!)) best = r;
    [rows[i], rows[best]] = [rows[best]!, rows[i]!];
    const pivot = rows[i]!;
    if (Math.abs(pivot[i]!) < 1e-5) return null;
    for (const row of rows) {
      if (row === pivot) continue;
      const k = row[i]! / pivot[i]!;
      for (let c = i; c < 5; c++) row[c]! -= k * pivot[c]!;
    }
  }
  return rows.map((row, i) => row[4]! / row[i]!);
}

/** Beyond this, in one frame, the outline did not move but change. */
const LEAP = 0.25;
/** The landmarks can be this old. How old depends on the computer. */
const LATE_S = 0.35;
/** How slowly they correct the outline, and from which difference on, in widths of the shoulders, quickly. */
const PULL_S = 5;
const FREE = 0.2;
const URGENT = 12;
/** For the landmarks to show up at the start, and after the user was away. */
const PATIENCE_S = 3;

/**
 * Follows the user's body. The outline is known in every frame and says how the head and shoulders move. The
 * landmarks are late and tremble, so they only keep that from drifting off.
 */
export class Tracker {
  body: Body | null = null;
  constructor(private readonly part = UPPER_BODY) {}
  private last: Level[] | null = null;
  private past: { at: number; body: Body }[] = [];
  private time = 0;
  private patience = PATIENCE_S;
  /** The body by the landmarks as seen from ours. Not the same when the outline had to do at first. */
  private gap: Body | null = null;
  private middle: Point = [0, 0];

  /** `mask` has two values per pixel, the first for the user. */
  next(
    mask: { data: Uint8Array; width: number; height: number },
    outline: Outline,
    pose: readonly PosePoint[] | null,
    aspect: number,
    dt: number,
  ): Body | null {
    this.time += dt;
    const seen = this.part.find(pose, aspect);
    const now = levelsOf(mask.data, mask.width, mask.height);
    const { last } = this;
    this.last = now;
    if (!last || !this.body) {
      this.patience -= dt;
      if (seen) this.body = this.gap ? without(seen, this.gap) : seen;
      else if (this.patience <= 0) this.body = this.byOutline(outline);
      if (!this.body) return null;
      if (seen) this.gap ??= { x: 0, y: 0, scale: 1, tilt: 0 };
    } else {
      const { body } = this;
      const motion = motionOf(last, now, body, this.part);
      if (motion.every((v) => Math.abs(v) < LEAP)) this.body = moved(body, motion);
    }
    this.past.push({ at: this.time, body: this.body });
    while (this.past.length > 2 && this.past[1]!.at <= this.time - LATE_S) this.past.shift();
    if (seen) this.correct(seen, dt);
    this.middle = outline.middle;
    return this.body;
  }

  /** The user is out of view. When they are back, the landmarks say where. */
  lose(): void {
    if (this.body) this.before = this.body;
    this.body = this.last = null;
    this.past = [];
    this.patience = PATIENCE_S;
  }
  private before: Body | null = null;

  private byOutline(outline: Outline): Body | null {
    const { before, middle } = this;
    if (!before) return this.part.guess(outline);
    return {
      ...before,
      x: before.x + outline.middle[0] - middle[0],
      y: before.y + outline.middle[1] - middle[1],
    };
  }

  private correct(seen: Body, dt: number): void {
    const then = this.past[0]!.body;
    if (!this.gap) {
      const [x, y] = toBody(then, [seen.x, seen.y]);
      this.gap = { x, y, scale: seen.scale / then.scale, tilt: seen.tilt - then.tilt };
      return;
    }
    const wanted = without(seen, this.gap);
    let off: Motion = [0, 0, 0, 0];
    let far = Infinity;
    // Where the user just came from cannot be wrong, so the nearest of those places counts.
    for (const { body: b } of this.past) {
      const d: Motion = [
        wanted.x - b.x,
        wanted.y - b.y,
        Math.log(wanted.scale / b.scale),
        wanted.tilt - b.tilt,
      ];
      const away = Math.hypot(d[0] / b.scale, d[1] / b.scale, d[2], d[3]);
      if (away < far) [off, far] = [d, away];
    }
    const k = 1 - Math.exp(-dt * (1 / PULL_S + URGENT * Math.max(0, far - FREE)));
    const pulled = ({ x, y, scale, tilt }: Body): Body => ({
      x: x + off[0] * k,
      y: y + off[1] * k,
      scale: scale * Math.exp(off[2] * k),
      tilt: tilt + off[3] * k,
    });
    for (const p of this.past) p.body = pulled(p.body);
    this.body = this.past[this.past.length - 1]!.body;
  }
}

/** Turned and made larger around its own middle. */
const moved = (b: Body, [x, y, larger, turn]: Motion): Body => ({
  x: b.x + x,
  y: b.y + y,
  scale: b.scale * Math.exp(larger),
  tilt: b.tilt + turn,
});
const without = (seen: Body, gap: Body): Body => {
  const [scale, tilt] = [seen.scale / gap.scale, seen.tilt - gap.tilt];
  const [c, s] = [Math.cos(tilt) * scale, Math.sin(tilt) * scale];
  return { x: seen.x - (gap.x * c - gap.y * s), y: seen.y - (gap.x * s + gap.y * c), scale, tilt };
};
