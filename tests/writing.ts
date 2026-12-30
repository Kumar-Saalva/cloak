import type { Spot } from '../src/effects/pen';

/**
 * The writing video shows a real photo of a hand whose finger tip follows this path: a circle, a Z, an S, an
 * X, a word in joined letters and two dashes, with the finger curled between them. It was made for these
 * tests and is not part of the saved versions. All in heights of the picture.
 */
type P = readonly [number, number];
const smooth = (p: P[], n = 24): P[] => [
  ...p.slice(0, -1).flatMap((b, i) => {
    const [a, c, d] = [p[i - 1] ?? b, p[i + 1] as P, p[i + 2] ?? (p[i + 1] as P)];
    return Array.from({ length: n }, (_, k): P => {
      const t = k / n;
      const at = (j: 0 | 1): number =>
        0.5 *
        (2 * b[j] +
          (c[j] - a[j]) * t +
          (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t ** 2 +
          (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t ** 3);
      return [at(0), at(1)];
    });
  }),
  p.at(-1) as P,
];
const circle = Array.from({ length: 73 }, (_, i): P => {
  const a = (i * Math.PI) / 36;
  return [0.33 + 0.13 * Math.sin(a), 0.3 - 0.13 * Math.cos(a)];
});
const LINES: P[][] = [
  circle,
  [
    [0.55, 0.18],
    [0.78, 0.18],
    [0.56, 0.42],
    [0.8, 0.42],
  ],
  smooth([
    [1.12, 0.2],
    [1.02, 0.17],
    [0.95, 0.24],
    [1.03, 0.3],
    [1.1, 0.37],
    [1.02, 0.44],
    [0.93, 0.41],
  ]),
  [
    [1.25, 0.2],
    [1.42, 0.4],
  ],
  [
    [1.42, 0.2],
    [1.25, 0.4],
  ],
  smooth([
    [0.3, 0.62],
    [0.36, 0.54],
    [0.4, 0.62],
    [0.4, 0.68],
    [0.46, 0.56],
    [0.52, 0.56],
    [0.52, 0.66],
    [0.58, 0.68],
    [0.66, 0.56],
    [0.6, 0.55],
    [0.6, 0.66],
    [0.7, 0.68],
    [0.78, 0.55],
  ]),
  [
    [0.92, 0.6],
    [1.0, 0.6],
  ],
  [
    [1.08, 0.6],
    [1.16, 0.6],
  ],
];
export const WRITTEN = LINES.length;

const GAP = 0.003;
const dense = (line: readonly P[]): P[] =>
  line.flatMap((p, i) => {
    const q = line[i + 1];
    if (!q) return [p];
    const n = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / GAP));
    return Array.from({ length: n }, (_, k): P => [
      p[0] + ((q[0] - p[0]) * k) / n,
      p[1] + ((q[1] - p[1]) * k) / n,
    ]);
  });
const PATH = LINES.flatMap(dense);
const nearest = ([x, y]: P, list: readonly P[]): number =>
  list.reduce((least, q) => Math.min(least, Math.hypot(x - q[0], y - q[1])), Infinity);

export interface Score {
  lines: number;
  /** Shares of the path that were not written, and of the ink that lies elsewhere. */
  missing: number;
  extra: number;
  /** So near the path are half and 95 % of the ink, in pixels of a picture 720 high. */
  median: number;
  most: number;
}
/** Compares what was written, as `Drawing` keeps it, with the path. */
export function score(lines: readonly (readonly Spot[])[], aspect = 16 / 9): Score {
  const ink = lines.flatMap((l) => dense(l.map((p): P => [p.x + aspect / 2, p.y])));
  // The model puts the tip a little inside the finger, everywhere alike. That is not an error of the pen.
  const few = ink.filter((_, i) => i % 9 === 0);
  let by: P = [0, 0.008];
  for (let r = 0, s = 0.012; r < 5; r++, s /= 2) {
    let least = Infinity;
    const from = by;
    for (let i = -2; i <= 2; i++)
      for (let j = -2; j <= 2; j++) {
        const at: P = [from[0] + i * s, from[1] + j * s];
        const off = few.reduce((a, p) => a + Math.min(0.03, nearest([p[0] - at[0], p[1] - at[1]], PATH)), 0);
        if (off < least) [least, by] = [off, at];
      }
  }
  const moved = ink.map((p): P => [p[0] - by[0], p[1] - by[1]]);
  const off = moved.map((p) => nearest(p, PATH)).sort((a, b) => a - b);
  const at = (share: number): number => (off[Math.floor((off.length - 1) * share)] ?? Infinity) * 720;
  return {
    lines: lines.length,
    missing: PATH.filter((p) => nearest(p, moved) > 0.012).length / PATH.length,
    extra: off.filter((v) => v > 0.018).length / PATH.length,
    median: at(0.5),
    most: at(0.95),
  };
}
