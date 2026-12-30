import type { Plate } from '../gl/room';

/** Brightness 0..255 of a small picture, and which of its pixels may be compared. */
export interface Grey {
  w: number;
  h: number;
  v: Float32Array;
  ok: Uint8Array;
}
/** To hand it over rather than copy it. */
export const buffersOf = ({ v, ok }: Grey): ArrayBufferLike[] => [v.buffer, ok.buffer];

export interface Shift {
  /** The view at p shows what the room picture has at p + (x, y), as fractions of the frame. */
  x: number;
  y: number;
  /** How well the outlines agree: 1 = perfectly, about 0 = by chance. */
  score: number;
}

/** Largest shift looked for, as a fraction of the frame. */
const FURTHEST = 0.22;
/** Weaker slopes than this are sensor noise. */
const FAINT = 5;
/** One glaring outline must not outvote all others. */
const STRONG = 40;
const MIN_POINTS = 60;
/** Enough points of the outlines to tell shifts apart; more only cost time, and the video waits. */
const ENOUGH = 900;

/** Shrinks a room picture; only parts that are known well count. */
export function greyOf(plate: Plate, w: number, h: number): Grey {
  const out: Grey = { w, h, v: new Float32Array(w * h), ok: new Uint8Array(w * h) };
  const { rgba, width, height } = plate;
  for (let y = 0, i = 0; y < h; y++)
    for (let x = 0; x < w; x++, i++) {
      let sum = 0;
      let known = 255;
      let n = 0;
      for (let v = Math.floor((y * height) / h); v < ((y + 1) * height) / h; v++)
        for (let u = Math.floor((x * width) / w); u < ((x + 1) * width) / w; u++, n++) {
          const o = (v * width + u) * 4;
          sum += (rgba[o] ?? 0) * 0.3 + (rgba[o + 1] ?? 0) * 0.59 + (rgba[o + 2] ?? 0) * 0.11;
          known = Math.min(known, rgba[o + 3] ?? 0);
        }
      out.v[i] = sum / Math.max(1, n);
      out.ok[i] = known > 200 ? 1 : 0;
    }
  return out;
}

function half(g: Grey): Grey {
  const w = g.w >> 1;
  const h = g.h >> 1;
  const out: Grey = { w, h, v: new Float32Array(w * h), ok: new Uint8Array(w * h) };
  for (let y = 0, i = 0; y < h; y++)
    for (let x = 0; x < w; x++, i++) {
      const o = y * 2 * g.w + x * 2;
      const four = [o, o + 1, o + g.w, o + g.w + 1];
      out.v[i] = four.reduce((s, k) => s + (g.v[k] ?? 0), 0) / 4;
      out.ok[i] = four.every((k) => g.ok[k]) ? 1 : 0;
    }
  return out;
}

interface Slopes {
  w: number;
  h: number;
  x: Float32Array;
  y: Float32Array;
  ok: Uint8Array;
}
/** Outlines rather than brightness, so another light does not matter. */
function slopes({ w, h, v, ok }: Grey): Slopes {
  const out: Slopes = {
    w,
    h,
    x: new Float32Array(w * h),
    y: new Float32Array(w * h),
    ok: new Uint8Array(w * h),
  };
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (!ok[i - 1] || !ok[i + 1] || !ok[i - w] || !ok[i + w]) continue;
      const gx = (v[i + 1] ?? 0) - (v[i - 1] ?? 0);
      const gy = (v[i + w] ?? 0) - (v[i - w] ?? 0);
      const k = Math.min(1, STRONG / Math.max(1, Math.hypot(gx, gy)));
      out.x[i] = gx * k;
      out.y[i] = gy * k;
      out.ok[i] = 1;
    }
  return out;
}

function search(live: Slopes, room: Slopes, cx: number, cy: number, rx: number, ry: number): Shift[] {
  const { w, h } = live;
  const edges: number[] = [];
  for (let i = 0; i < w * h; i++)
    if (live.ok[i] && Math.hypot(live.x[i] ?? 0, live.y[i] ?? 0) > FAINT) edges.push(i);
  const every = Math.ceil(edges.length / ENOUGH);
  const some = every > 1 ? edges.filter((_, k) => k % every === 0) : edges;
  const out: Shift[] = [];
  for (let dy = cy - ry; dy <= cy + ry; dy++)
    for (let dx = cx - rx; dx <= cx + rx; dx++) {
      let both = 0;
      let a = 0;
      let b = 0;
      let n = 0;
      for (const i of some) {
        const x = (i % w) + dx;
        const y = Math.floor(i / w) + dy;
        const j = y * w + x;
        if (x < 0 || x >= w || y < 0 || y >= h || !room.ok[j]) continue;
        const [ax, ay] = [live.x[i] ?? 0, live.y[i] ?? 0];
        const [bx, by] = [room.x[j] ?? 0, room.y[j] ?? 0];
        both += ax * bx + ay * by;
        a += ax * ax + ay * ay;
        b += bx * bx + by * by;
        n++;
      }
      // A small overlap agrees by chance.
      const score = n < Math.max(MIN_POINTS, some.length * 0.3) ? 0 : both / Math.sqrt(a * b + 1);
      out.push({ x: dx, y: dy, score });
    }
  return out;
}
const top = (s: Shift[]): Shift => s.reduce((a, b) => (b.score > a.score ? b : a), { x: 0, y: 0, score: 0 });

/** Finds how far the view has shifted against the room picture, at a quarter of the work of full size. */
function findShift(live: Grey, room: Grey): Shift {
  const [a, b] = [slopes(half(live)), slopes(half(room))];
  const rough = top(search(a, b, 0, 0, Math.round(a.w * FURTHEST), Math.round(a.h * FURTHEST)));
  if (!rough.score) return rough;
  const near = search(slopes(live), slopes(room), rough.x * 2, rough.y * 2, 2, 2);
  const best = top(near);
  const at = (x: number, y: number): number => near.find((s) => s.x === x && s.y === y)?.score ?? 0;
  // Between whole pixels: the top of a parabola through the best score and its neighbours.
  const peak = (before: number, after: number): number => {
    const bend = before + after - 2 * best.score;
    return before && after && bend < 0 ? (before - after) / (2 * bend) : 0;
  };
  return {
    x: (best.x + peak(at(best.x - 1, best.y), at(best.x + 1, best.y))) / live.w,
    y: (best.y + peak(at(best.x, best.y - 1), at(best.x, best.y + 1))) / live.h,
    score: best.score,
  };
}

/** The room picture as seen from the new angle. What has only now come into view is unknown. */
export function shiftPlate(plate: Plate, by: Shift): Plate {
  const { width: w, height: h } = plate;
  const dx = Math.round(by.x * w);
  const dy = Math.round(by.y * h);
  const rgba = new Uint8Array(w * h * 4);
  const from = Math.max(0, dx);
  const to = Math.min(w, w + dx);
  for (let y = Math.max(0, -dy); y < Math.min(h, h - dy); y++) {
    const row = (y + dy) * w;
    rgba.set(plate.rgba.subarray((row + from) * 4, (row + to) * 4), (y * w + from - dx) * 4);
  }
  return { width: w, height: h, rgba, captured: false };
}

// --- Turn, zoom and tilt -------------------------------------------------------------------------

/**
 * Where a spot of the view lies in the room picture, as a 3x3 matrix by rows. Its places are measured from the
 * middle of the picture, in halves of its width, so that a turn is a turn in any shape of picture.
 */
export type Warp = readonly number[];
const SAME: Warp = [1, 0, 0, 0, 1, 0, 0, 0, 1];

const times = (a: Warp, b: Warp): Warp =>
  SAME.map((_, i) => {
    const r = i - (i % 3);
    return [0, 1, 2].reduce((sum, k) => sum + (a[r + k] ?? 0) * (b[k * 3 + (i % 3)] ?? 0), 0);
  });

/** What a small step of each kind does: sideways, up, zoom, turn, and then two each of stretch and tilt. */
const KINDS: Warp[] = [
  [0, 0, 1, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 1, 0, 0, 0],
  [1, 0, 0, 0, 1, 0, 0, 0, 0],
  [0, -1, 0, 1, 0, 0, 0, 0, 0],
  [1, 0, 0, 0, -1, 0, 0, 0, 0],
  [0, 1, 0, 1, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, -1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, -1, 0],
];
/** Turns to start from, about 5 degrees apart. */
const TURNS = [0, 0.09, -0.09];
/** Points per step. More only cost time. */
const SAMPLES = 5000;

/** Solves a small set of equations. Null when they do not decide the answer. */
function solve(m: Float64Array, v: Float64Array, n: number): Float64Array | null {
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r * n + c]!) > Math.abs(m[p * n + c]!)) p = r;
    if (Math.abs(m[p * n + c]!) < 1e-9) return null;
    if (p !== c) {
      for (let k = 0; k < n; k++) [m[c * n + k], m[p * n + k]] = [m[p * n + k]!, m[c * n + k]!];
      [v[c], v[p]] = [v[p]!, v[c]!];
    }
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const by = m[r * n + c]! / m[c * n + c]!;
      if (!by) continue;
      for (let k = c; k < n; k++) m[r * n + k] = m[r * n + k]! - by * m[c * n + k]!;
      v[r] = v[r]! - by * v[c]!;
    }
  }
  return v.map((x, i) => x / m[i * n + i]!);
}

/** A picture between its pixels, or -1 where it is not known. */
function between({ w, h, v, ok }: Grey, x: number, y: number): number {
  const i = Math.floor(x);
  const j = Math.floor(y);
  if (i < 0 || j < 0 || i >= w - 1 || j >= h - 1) return -1;
  const o = j * w + i;
  if (!ok[o] || !ok[o + 1] || !ok[o + w] || !ok[o + w + 1]) return -1;
  const [fx, fy] = [x - i, y - j];
  return (v[o]! * (1 - fx) + v[o + 1]! * fx) * (1 - fy) + (v[o + w]! * (1 - fx) + v[o + w + 1]! * fx) * fy;
}

/**
 * Gauss-Newton: from where the pictures still differ, and how each kind of step would change that, works out
 * the best step, and repeats. Another light is part of the answer, and whatever differs much more than the
 * rest, such as something that has come into view, hardly counts.
 */
function refine(live: Grey, room: Grey, start: Warp, kinds: number, steps: number, aspect: number): Warp {
  const { w, h } = live;
  const n = kinds + 2;
  const every = Math.max(1, Math.floor((w * h) / SAMPLES));
  let warp = start;
  let [gain, offset] = [1, 0];
  let spread = 40;
  const row = new Float64Array(n);
  const [sx, sy] = [w / 2, (h / 2) * (1 / aspect)];
  for (let step = 0; step < steps; step++) {
    const m = new Float64Array(n * n);
    const v = new Float64Array(n);
    const off: number[] = [];
    for (let i = step % every; i < w * h; i += every) {
      if (!live.ok[i]) continue;
      const x = ((i % w) + 0.5) / sx - 1;
      const y = (Math.floor(i / w) + 0.5) / sy - aspect;
      const z = warp[6]! * x + warp[7]! * y + warp[8]!;
      const u = (warp[0]! * x + warp[1]! * y + warp[2]!) / z;
      const t = (warp[3]! * x + warp[4]! * y + warp[5]!) / z;
      const [px, py] = [(u + 1) * sx - 0.5, (t + aspect) * sy - 0.5];
      const c = between(room, px, py);
      const [l, r] = [between(room, px - 1, py), between(room, px + 1, py)];
      const [a, b] = [between(room, px, py - 1), between(room, px, py + 1)];
      if (c < 0 || l < 0 || r < 0 || a < 0 || b < 0) continue;
      const wrong = live.v[i]! - (gain * c + offset);
      off.push(Math.abs(wrong));
      const far = wrong / (4.7 * spread);
      if (Math.abs(far) >= 1) continue;
      const weight = (1 - far * far) ** 2;
      const [gx, gy] = [((gain * (r - l)) / 2) * sx, ((gain * (b - a)) / 2) * sy];
      row[0] = gx;
      row[1] = gy;
      row[2] = gx * u + gy * t;
      row[3] = gy * u - gx * t;
      if (kinds > 4) {
        row[4] = gx * u - gy * t;
        row[5] = gx * t + gy * u;
        row[6] = row[2] * u;
        row[7] = row[2] * t;
      }
      row[kinds] = c;
      row[kinds + 1] = 1;
      for (let p = 0; p < n; p++) {
        v[p] = v[p]! + weight * row[p]! * wrong;
        for (let q = p; q < n; q++) m[p * n + q] = m[p * n + q]! + weight * row[p]! * row[q]!;
      }
    }
    if (off.length < MIN_POINTS) return start;
    for (let p = 0; p < n; p++) {
      for (let q = 0; q < p; q++) m[p * n + q] = m[q * n + p]!;
      // Where the pictures are plain, nothing says how to step, so it stays.
      m[p * n + p] = m[p * n + p]! * 1.0001 + 1e-3;
    }
    const by = solve(m, v, n);
    if (!by) return start;
    gain = Math.min(1.6, Math.max(0.6, gain + by[kinds]!));
    offset += by[kinds + 1]!;
    let change = SAME;
    for (let k = 0; k < kinds; k++) change = change.map((c, i) => c + by[k]! * KINDS[k]![i]!);
    warp = times(change, warp);
    warp = warp.map((c) => c / warp[8]!);
    off.sort((a, b) => a - b);
    spread = Math.max(2, 1.48 * (off[off.length >> 1] ?? 0));
  }
  return warp;
}

/** The room picture as the view would show it. */
function seen(room: Grey, warp: Warp, aspect: number): Grey {
  const { w, h } = room;
  const out: Grey = { w, h, v: new Float32Array(w * h), ok: new Uint8Array(w * h) };
  const [sx, sy] = [w / 2, h / 2 / aspect];
  for (let i = 0; i < w * h; i++) {
    const x = ((i % w) + 0.5) / sx - 1;
    const y = (Math.floor(i / w) + 0.5) / sy - aspect;
    const z = warp[6]! * x + warp[7]! * y + warp[8]!;
    const c = between(
      room,
      ((warp[0]! * x + warp[1]! * y + warp[2]!) / z + 1) * sx - 0.5,
      ((warp[3]! * x + warp[4]! * y + warp[5]!) / z + aspect) * sy - 0.5,
    );
    out.v[i] = Math.max(0, c);
    out.ok[i] = c < 0 ? 0 : 1;
  }
  return out;
}

export interface View {
  warp: Warp;
  /** How well the outlines agree: 1 = perfectly, about 0 = by chance. */
  score: number;
  /** The furthest that a corner has moved, as a fraction of the width. */
  far: number;
  /** Set when a plain shift fits as well as anything, which keeps the picture as sharp as it is. */
  shift: Shift | null;
}

/** Finds the room picture in a new view of the same room. `aspect`: height to width. */
export function findView(live: Grey, room: Grey, aspect: number): View {
  const shift = findShift(live, room);
  const shifted: Warp = [1, 0, shift.x * 2, 0, 1, shift.y * 2 * aspect, 0, 0, 1];
  const plain = { warp: shifted, score: shift.score, far: Math.hypot(shift.x, shift.y * aspect), shift };
  const sizes: [Grey, Grey][] = [[live, room]];
  for (let i = 0; i < 2; i++) sizes.push(sizes[i]!.map(half) as [Grey, Grey]);
  // Small pictures are quick, so there it starts from several angles, and goes on from the best answer.
  const [coarse, middle] = [sizes[2]!, sizes[1]!];
  let warp = shifted;
  let best = 0;
  // After a large turn the best plain shift may be a wrong one, so it also starts from no shift at all.
  for (const from of [shifted, SAME])
    for (const turn of TURNS) {
      const start = times(from, [1, -turn, 0, turn, 1, 0, 0, 0, 1]);
      const end = refine(...coarse, start, 4, 12, aspect);
      const score = agreement(middle[0], seen(middle[1], end, aspect));
      if (score > best) [warp, best] = [end, score];
    }
  warp = refine(...middle, warp, 4, 10, aspect);
  warp = refine(live, room, warp, 8, 12, aspect);
  const score = agreement(live, seen(room, warp, aspect));
  const before = agreement(live, seen(room, shifted, aspect));
  const far = furthest(warp, SAME, aspect);
  // A turned picture is a little softer than a shifted one, so it is used only if that shows.
  const better = 1 - score < (1 - before) * CLEARLY && furthest(warp, shifted, aspect) > VISIBLE;
  return better && far < FURTHEST * 1.5 ? { warp, score, far, shift: null } : plain;
}
/** This share of what a plain shift gets wrong may be left... */
const CLEARLY = 0.8;
/** ...and some corner must be better by this much, as a fraction of the width: about 2 pixels. */
const VISIBLE = 0.0015;

/** The furthest that the two put any corner of the picture apart, as a fraction of its width. */
function furthest(one: Warp, other: Warp, aspect: number): number {
  const place = (m: Warp, x: number, y: number): [number, number] => {
    const z = Math.max(1e-3, m[6]! * x + m[7]! * y + m[8]!);
    return [(m[0]! * x + m[1]! * y + m[2]!) / z, (m[3]! * x + m[4]! * y + m[5]!) / z];
  };
  let far = 0;
  for (const x of [-1, 1])
    for (const y of [-aspect, aspect]) {
      const [a, b] = [place(one, x, y), place(other, x, y)];
      far = Math.max(far, Math.hypot(a[0] - b[0], a[1] - b[1]) / 2);
    }
  return far;
}

/** Outlines must agree this well to believe that it is the same room from another angle. */
const SAME_ROOM = 0.45;
/** With turn, zoom and tilt there are more ways to agree by chance. */
const SAME_ROOM_TURNED = 0.55;
/** Nothing has moved when every corner stays this close, as a fraction of the width. */
const STILL = 0.7 / 256;
/** The room picture moved to fit, 'same' if only something large came into view, or null if it is another room. */
export type Fitted = Plate | 'same' | null;

/** After a bump: finds the same room in the new view. Takes several frames' time. */
export function fitRoom(live: Grey, room: Plate): Fitted {
  const { warp, score, far, shift } = findView(live, greyOf(room, live.w, live.h), room.height / room.width);
  if (score < (shift ? SAME_ROOM : SAME_ROOM_TURNED)) return null;
  if (far < STILL) return 'same';
  return shift ? shiftPlate(room, shift) : warpPlate(room, warp);
}

function agreement(live: Grey, room: Grey): number {
  return top(search(slopes(live), slopes(room), 0, 0, 0, 0)).score;
}

/** The room picture as seen from the new angle. What has only now come into view is unknown. */
export function warpPlate(plate: Plate, warp: Warp): Plate {
  const { width: w, height: h, rgba: from } = plate;
  const rgba = new Uint8Array(w * h * 4);
  const s = w / 2;
  const aspect = h / w;
  // Catmull-Rom, which keeps fine lines where a plain mix of four neighbours would blur them.
  const [kx, ky] = [new Float32Array(4), new Float32Array(4)];
  const weigh = (k: Float32Array, t: number): void => {
    k[0] = ((2 - t) * t - 1) * t * 0.5;
    k[1] = ((3 * t - 5) * t * t + 2) * 0.5;
    k[2] = ((4 - 3 * t) * t + 1) * t * 0.5;
    k[3] = (t - 1) * t * t * 0.5;
  };
  for (let j = 0, o = 0; j < h; j++) {
    const y = (j + 0.5) / s - aspect;
    for (let i = 0; i < w; i++, o += 4) {
      const x = (i + 0.5) / s - 1;
      const z = warp[6]! * x + warp[7]! * y + warp[8]!;
      const u = ((warp[0]! * x + warp[1]! * y + warp[2]!) / z + 1) * s - 0.5;
      const v = ((warp[3]! * x + warp[4]! * y + warp[5]!) / z + aspect) * s - 0.5;
      const [a, b] = [Math.floor(u), Math.floor(v)];
      if (a < 0 || b < 0 || a >= w - 1 || b >= h - 1) continue;
      weigh(kx, u - a);
      weigh(ky, v - b);
      let [red, green, blue] = [0, 0, 0];
      for (let q = 0; q < 4; q++) {
        const line = Math.min(h - 1, Math.max(0, b + q - 1)) * w;
        for (let p = 0; p < 4; p++) {
          const k = kx[p]! * ky[q]!;
          const at = (line + Math.min(w - 1, Math.max(0, a + p - 1))) * 4;
          red += from[at]! * k;
          green += from[at + 1]! * k;
          blue += from[at + 2]! * k;
        }
      }
      rgba[o] = Math.min(255, Math.max(0, red + 0.5));
      rgba[o + 1] = Math.min(255, Math.max(0, green + 0.5));
      rgba[o + 2] = Math.min(255, Math.max(0, blue + 0.5));
      const at = (b * w + a) * 4 + 3;
      rgba[o + 3] = Math.min(from[at]!, from[at + 4]!, from[at + w * 4]!, from[at + w * 4 + 4]!);
    }
  }
  return { width: w, height: h, rgba, captured: false };
}
