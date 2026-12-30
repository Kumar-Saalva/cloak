import type { SnapLesson, SnapSound, SnapWeights } from '../shared/snap-lesson';
import general from './snap-weights.json';
import others from './snap-others.json';

/**
 * Fits the snap weights again for one person: from the general ones, with their own snaps and noises and
 * with other sudden sounds that come with Cloak (public-domain clips of FSD50K, kept as numbers).
 *
 * Simulated with 39 people, five snaps each: 62% of their snaps recognised before, 76% after, and 2% before,
 * 39% after for the quarter that fared worst. Nobody was worse off. Of other sudden sounds 1.9% count as a
 * snap instead of 1.7%.
 */

/** Pull towards the general weights. */
const PULL = 1e-3;
/** What the user's snaps and noises weigh, as a share of all the other sounds. */
const SNAPS = 0.1;
const NOISES = 0.05;
/** The shape's numbers are brought to this spread, so that the pull treats them like the labels. */
const SPREAD = 0.3;
const NAMES = Object.keys(general.labels);
/** All labels, the shape, and one that is always 1. */
const SIZE = NAMES.length + general.shape.length + 1;

/** The general weights in the order in which `score` reads them. */
export const GENERAL: SnapWeights = {
  base: general.bias,
  labels: Object.values(general.labels),
  shape: general.shape.map(([, w = 0]) => w),
  bias: general.bias,
};
/** A person's weights are of no use once the general ones have changed. */
export const usable = (w: SnapWeights | null): w is SnapWeights =>
  !!w &&
  w.base === GENERAL.base &&
  w.labels.length === GENERAL.labels.length &&
  w.shape.length === GENERAL.shape.length;

/** Before it is made into 0..1: above 0 means rather a snap. */
export function rawScore(s: Pick<SnapSound, 'labels' | 'shape'>, w: SnapWeights): number {
  let sum = w.bias;
  for (let i = 0; i < NAMES.length; i++) sum += (w.labels[i] ?? 0) * Math.sqrt(s.labels[i] ?? 0);
  general.shape.forEach(([mean = 0], i) => (sum += (w.shape[i] ?? 0) * ((s.shape[i] ?? mean) - mean)));
  return sum;
}
export const labelsOf = (scores: ReadonlyMap<string, number>): number[] =>
  NAMES.map((n) => scores.get(n) ?? 0);

const row = (s: Pick<SnapSound, 'labels' | 'shape'>): Float64Array => {
  const x = new Float64Array(SIZE);
  s.labels.forEach((v, i) => (x[i] = Math.sqrt(v)));
  general.shape.forEach(([mean = 0], i) => {
    x[NAMES.length + i] = (((s.shape[i] ?? mean) - mean) / (others.spread[i] ?? 1)) * SPREAD;
  });
  x[SIZE - 1] = 1;
  return x;
};
const pack = (w: SnapWeights): Float64Array =>
  Float64Array.from([...w.labels, ...w.shape.map((v, i) => (v * (others.spread[i] ?? 1)) / SPREAD), w.bias]);
const unpack = (q: Float64Array): SnapWeights => ({
  base: GENERAL.base,
  labels: [...q.subarray(0, NAMES.length)],
  shape: [...q.subarray(NAMES.length, SIZE - 1)].map((v, i) => (v * SPREAD) / (others.spread[i] ?? 1)),
  bias: q[SIZE - 1] ?? 0,
});

interface Others {
  rows: Float64Array[];
  /** The recording that each belongs to, and whether it passes the strict first step. */
  of: Int16Array;
  strict: Uint8Array;
  weight: number[];
}
let known: Others | null = null;
function otherSounds(): Others {
  if (known) return known;
  const bytes = (text: string): ArrayBuffer => Uint8Array.from(atob(text), (c) => c.charCodeAt(0)).buffer;
  const of = new Int16Array(bytes(others.of));
  const clip = new Int16Array(bytes(others.clip));
  const labels = new Uint8Array(bytes(others.labels));
  const shape = new Int16Array(bytes(others.shape));
  const n = general.shape.length;
  const count = new Map<number, number>();
  for (const c of clip) count.set(c, (count.get(c) ?? 0) + 1);
  known = {
    of,
    strict: new Uint8Array(bytes(others.strict)),
    rows: [...of].map((_, r) =>
      row({
        labels: [...labels.subarray(r * NAMES.length, (r + 1) * NAMES.length)].map((v) => v / 256),
        shape: [...shape.subarray(r * n, (r + 1) * n)].map((v) => v / 1000),
      }),
    ),
    // Many moments of one clip say little more than one.
    weight: [...clip].map((c) => 1 / Math.sqrt(count.get(c) ?? 1)),
  };
  return known;
}

/** Solves H x = g for a symmetric, positive H, of which only the lower half is read. H is overwritten. */
function solve(H: Float64Array, g: Float64Array): Float64Array {
  const n = g.length;
  for (let j = 0; j < n; j++) {
    for (let i = j; i < n; i++) {
      let v = H[i * n + j]!;
      for (let k = 0; k < j; k++) v -= H[i * n + k]! * H[j * n + k]!;
      H[i * n + j] = i === j ? Math.sqrt(v) : v / H[j * n + j]!;
    }
  }
  const x = g.slice();
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < i; k++) x[i]! -= H[i * n + k]! * x[k]!;
    x[i]! /= H[i * n + i]!;
  }
  for (let i = n - 1; i >= 0; i--) {
    for (let k = i + 1; k < n; k++) x[i]! -= H[k * n + i]! * x[k]!;
    x[i]! /= H[i * n + i]!;
  }
  return x;
}

const dot = (a: Float64Array, b: Float64Array): number => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
};

/** Logistic regression that starts from `prior` and is pulled towards it (Newton's method). */
function fit(rows: Float64Array[], isSnap: boolean[], weight: number[], prior: Float64Array): Float64Array {
  const q = prior.slice();
  const total = weight.reduce((s, w) => s + w, 0);
  for (let round = 0; round < 12; round++) {
    const H = new Float64Array(SIZE * SIZE);
    const g = q.map((v, i) => PULL * (v - prior[i]!));
    rows.forEach((x, r) => {
      const p = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, dot(x, q)))));
      const w = weight[r]! / total;
      const slope = w * (p - (isSnap[r] ? 1 : 0));
      const bend = w * p * (1 - p) + 1e-9;
      for (let i = 0; i < SIZE; i++) {
        const v = x[i]!;
        if (!v) continue;
        g[i]! += slope * v;
        const b = bend * v;
        for (let j = 0; j <= i; j++) H[i * SIZE + j]! += b * x[j]!;
      }
    });
    for (let i = 0; i < SIZE; i++) H[i * SIZE + i]! += PULL + 1e-9;
    const step = solve(H, g);
    let most = 0;
    for (let i = 0; i < SIZE; i++) {
      q[i]! -= step[i]!;
      most = Math.max(most, Math.abs(step[i]!));
    }
    if (most < 1e-3) break;
  }
  return q;
}

/** The highest score of each recording. */
function best(o: Others, q: Float64Array, strictOnly: boolean): number[] {
  const top = new Array<number>(others.sounds).fill(-Infinity);
  o.rows.forEach((x, r) => {
    if (strictOnly && !o.strict[r]) return;
    const at = o.of[r]!;
    top[at] = Math.max(top[at]!, dot(x, q));
  });
  return top.sort((a, b) => b - a);
}

/** `at` is the raw score from which a sound counts, at medium sensitivity. */
function refit(snaps: SnapSound[], noises: SnapSound[], at: number): SnapWeights {
  const o = otherSounds();
  const prior = pack(GENERAL);
  const sum = o.weight.reduce((s, w) => s + w, 0);
  const share = (list: SnapSound[], part: number): number[] => list.map(() => (part * sum) / list.length);
  const q = fit(
    [...snaps.map(row), ...noises.map(row), ...o.rows],
    [...snaps.map(() => true), ...noises.map(() => false), ...o.rows.map(() => false)],
    [...share(snaps, SNAPS), ...share(noises, NOISES), ...o.weight],
    prior,
  );
  // As many of the other sounds as before may pass, now that the first step is looser too.
  const pass = Math.max(1, best(o, prior, true).filter((v) => v >= at).length);
  const after = best(o, q, false);
  q[SIZE - 1]! -= ((after[pass - 1] ?? at) + (after[pass] ?? at)) / 2 - at;
  return unpack(q);
}

/**
 * Learns from one lesson, and tells whether it helped. Each snap is judged by weights that were fitted
 * without it, and the noises by weights that never met them, since anything scores well on what it learned.
 */
export function learn(snaps: SnapSound[], noises: SnapSound[], at: number): SnapLesson {
  const before = {
    snaps: snaps.filter((s) => s.strict && rawScore(s, GENERAL) >= at).length,
    noises: noises.filter((s) => s.strict && rawScore(s, GENERAL) >= at).length,
  };
  const unseen = noises.length ? refit(snaps, [], at) : GENERAL;
  const after = {
    snaps: snaps.filter(
      (s) =>
        rawScore(
          s,
          refit(
            snaps.filter((x) => x !== s),
            noises,
            at,
          ),
        ) >= at,
    ).length,
    noises: noises.filter((s) => rawScore(s, unseen) >= at).length,
  };
  const better = after.snaps - after.noises > before.snaps - before.noises;
  return { of: snaps.length, before, after, weights: better ? refit(snaps, noises, at) : null };
}
