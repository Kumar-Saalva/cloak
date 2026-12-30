import type { Spot } from './pen';

/** What a hand meant to draw, and the points of the clean version. */
export interface Shape {
  name: 'line' | 'circle' | 'triangle' | 'box' | 'arrow' | 'star' | 'heart';
  points: Spot[];
  middle: Spot;
  /** From the middle to the edge, on average. */
  radius: number;
}

/** Smaller drawings are letters. In heights of the picture. */
const SMALLEST = 0.12;
/** The mean distance between a drawing and its shape, against the size, up to which the shape was meant. */
const SURE = 0.034;
/** The best shape must fit this much better than the next one. */
const CLEARER = 0.8;
/** The gap between both ends of a closed shape, against the way along it. */
const CLOSED = 0.12;

const apart = (a: Spot, b: Spot): number => Math.hypot(a.x - b.x, a.y - b.y);
const wayOf = (p: readonly Spot[]): number =>
  p.reduce((s, q, i) => s + (i ? apart(q, p[i - 1] as Spot) : 0), 0);

/** The same line as `n` points at equal distances. */
export function resample(line: readonly Spot[], n: number): Spot[] {
  const [first] = line;
  if (!first) return [];
  const step = wayOf(line) / (n - 1);
  const out: Spot[] = [{ x: first.x, y: first.y }];
  let left = step;
  let from: Spot = first;
  for (const to of line.slice(1)) {
    let d = apart(from, to);
    while (d >= left && d > 0 && out.length < n) {
      from = { x: from.x + ((to.x - from.x) * left) / d, y: from.y + ((to.y - from.y) * left) / d };
      out.push(from);
      d = apart(from, to);
      left = step;
    }
    left -= d;
    from = to;
  }
  const last = line.at(-1) as Spot;
  while (out.length < n) out.push({ x: last.x, y: last.y });
  return out;
}

/** The corners of a line: the points without which it would look different (Ramer, Douglas, Peucker). */
function corners(line: readonly Spot[], within: number): Spot[] {
  const [a, b] = [line[0], line.at(-1)];
  if (!a || !b || line.length < 3) return [...line];
  const long = apart(a, b);
  let far = 0;
  let at = 0;
  line.forEach((p, i) => {
    const d = long
      ? Math.abs((b.x - a.x) * (a.y - p.y) - (a.x - p.x) * (b.y - a.y)) / long
      : Math.hypot(p.x - a.x, p.y - a.y);
    if (d > far) [far, at] = [d, i];
  });
  if (far <= within || at === 0 || at === line.length - 1) return [a, b];
  return [...corners(line.slice(0, at + 1), within).slice(0, -1), ...corners(line.slice(at), within)];
}

/** Mean distance from each point to the nearest of the others, both ways round. */
function misfit(a: readonly Spot[], b: readonly Spot[]): number {
  const one = (from: readonly Spot[], to: readonly Spot[]): number =>
    from.reduce((s, p) => s + to.reduce((least, q) => Math.min(least, apart(p, q)), Infinity), 0) /
    from.length;
  return Math.max(one(a, b), one(b, a));
}

const ring = (n: number, at: (turn: number, i: number) => Spot): Spot[] =>
  Array.from({ length: n + 1 }, (_, i) => at((i / n) * 2 * Math.PI, i % n));
const round = (middle: Spot, rx: number, ry: number): Spot[] =>
  ring(72, (a) => ({ x: middle.x + rx * Math.sin(a), y: middle.y - ry * Math.cos(a) }));

/** Replaces nothing unless it is sure: null for writing and for everything it does not know. */
export function recognise(line: readonly Spot[]): Shape | null {
  const N = 96;
  const ink = resample(line, N);
  const [xs, ys] = [ink.map((p) => p.x), ink.map((p) => p.y)];
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const [w, h] = [right - left, bottom - top];
  const size = Math.hypot(w, h);
  if (Math.max(w, h) < SMALLEST) return null;
  const way = wayOf(ink);
  const [start, end] = [ink[0], ink.at(-1)] as [Spot, Spot];
  const middle = { x: (left + right) / 2, y: (top + bottom) / 2 };
  const found: { name: Shape['name']; points: Spot[] }[] = [];
  if (apart(start, end) < way * CLOSED) {
    const even = w / h > 0.78 && w / h < 1.28;
    const r = (w + h) / 4;
    found.push({ name: 'circle', points: round(middle, even ? r : w / 2, even ? r : h / 2) });
    // From the point furthest from the middle, which is a corner if there are any.
    const far = ink.reduce((m, p, i) => (apart(p, middle) > apart(ink[m] as Spot, middle) ? i : m), 0);
    const loop = [...ink.slice(far), ...ink.slice(0, far)];
    const opposite = loop.reduce(
      (m, p, i) => (apart(p, loop[0] as Spot) > apart(loop[m] as Spot, loop[0] as Spot) ? i : m),
      0,
    );
    const within = size * 0.075;
    const bends = [
      ...corners(loop.slice(0, opposite + 1), within).slice(0, -1),
      ...corners([...loop.slice(opposite), loop[0] as Spot], within).slice(0, -1),
    ];
    if (bends.length === 3) found.push({ name: 'triangle', points: [...bends, bends[0] as Spot] });
    if (bends.length === 4) found.push({ name: 'box', points: box(bends, { left, right, top, bottom }) });
    found.push({ name: 'heart', points: heart(left, right, top, bottom) }, ...stars(ink));
  } else {
    if (apart(start, end) > way * 0.9) found.push({ name: 'line', points: [start, end] });
    const arrow = arrowOf(corners(ink, size * 0.06), size);
    if (arrow) found.push({ name: 'arrow', points: arrow });
  }
  const fits = found
    .map((s) => ({ ...s, off: misfit(ink, resample(s.points, N)) / size }))
    .sort((a, b) => a.off - b.off);
  const [best] = fits;
  if (!best || best.off > SURE) return null;
  const next = fits.find((s) => s.name !== best.name);
  if (next && best.off > next.off * CLEARER) return null;
  return {
    name: best.name,
    points: best.points,
    middle,
    radius: (w + h) / 4,
  };
}

/** Upright if it nearly is. Otherwise turned, with right angles. */
function box(
  c: Spot[],
  { left, right, top, bottom }: { left: number; right: number; top: number; bottom: number },
): Spot[] {
  const [a, b, , d] = c as [Spot, Spot, Spot, Spot];
  // Every side says how far the box is turned; four times the angle makes them agree.
  let [sin, cos] = [0, 0];
  c.forEach((p, i) => {
    const q = c[(i + 1) % 4] as Spot;
    const angle = Math.atan2(q.y - p.y, q.x - p.x) * 4;
    const long = apart(p, q);
    sin += Math.sin(angle) * long;
    cos += Math.cos(angle) * long;
  });
  const turn = Math.atan2(sin, cos) / 4;
  if (Math.abs(turn) < 0.2)
    return [
      { x: left, y: top },
      { x: right, y: top },
      { x: right, y: bottom },
      { x: left, y: bottom },
      { x: left, y: top },
    ];
  const m = { x: c.reduce((s, p) => s + p.x, 0) / 4, y: c.reduce((s, p) => s + p.y, 0) / 4 };
  const [cx, sx] = [Math.cos(turn), Math.sin(turn)];
  const along = c.map((p) => Math.abs((p.x - m.x) * cx + (p.y - m.y) * sx)).reduce((s, v) => s + v, 0) / 4;
  const across = c.map((p) => Math.abs((p.y - m.y) * cx - (p.x - m.x) * sx)).reduce((s, v) => s + v, 0) / 4;
  if (!a || !b || !d) return c;
  return (
    [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
      [-1, -1],
    ] as const
  ).map(([i, j]) => ({
    x: m.x + i * along * cx - j * across * sx,
    y: m.y + i * along * sx + j * across * cx,
  }));
}

/** Stretched to fill the same place as the drawing. */
function heart(left: number, right: number, top: number, bottom: number): Spot[] {
  const raw = ring(80, (a) => ({
    x: 16 * Math.sin(a) ** 3,
    y: -(13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a)),
  }));
  const ys = raw.map((p) => p.y);
  const [low, high] = [Math.min(...ys), Math.max(...ys)];
  return raw.map((p) => ({
    x: left + ((p.x + 16) / 32) * (right - left),
    y: top + ((p.y - low) / (high - low)) * (bottom - top),
  }));
}

/** Drawn in one go with crossing lines, or as an outline; turned to fit best. */
function stars(ink: Spot[]): { name: 'star'; points: Spot[] }[] {
  const c = {
    x: ink.reduce((s, p) => s + p.x, 0) / ink.length,
    y: ink.reduce((s, p) => s + p.y, 0) / ink.length,
  };
  // The five tips are the furthest points, so a high value among the distances is the size.
  const far = ink.map((p) => apart(p, c)).sort((a, b) => b - a);
  const r = far[Math.floor(ink.length * 0.05)] ?? 0;
  const few = ink.filter((_, i) => i % 3 === 0);
  const kinds = [
    (turn: number) =>
      ring(5, (a) => ({ x: c.x + r * Math.sin(a * 2 + turn), y: c.y - r * Math.cos(a * 2 + turn) })),
    (turn: number) =>
      ring(10, (a, i) => {
        const long = i % 2 ? r * 0.42 : r;
        return { x: c.x + long * Math.sin(a + turn), y: c.y - long * Math.cos(a + turn) };
      }),
  ];
  return kinds.map((make) => {
    let best = make(0);
    let least = Infinity;
    for (let deg = -36; deg < 36; deg += 4) {
      const star = make((deg * Math.PI) / 180);
      const off = misfit(few, resample(star, 40));
      if (off < least) [best, least] = [star, off];
    }
    return { name: 'star', points: best };
  });
}

/** A shaft with a head: along the shaft, back along one side, and out to the other. */
function arrowOf(c: Spot[], size: number): Spot[] | null {
  const [from, tip] = c as [Spot, Spot];
  const long = c.length > 3 ? apart(from, tip) : 0;
  if (long < size * 0.6 || c.length > 6) return null;
  // The ends of the head are the corners away from the tip, one on each side of the shaft.
  const side = (p: Spot): number =>
    ((tip.x - from.x) * (p.y - from.y) - (tip.y - from.y) * (p.x - from.x)) / long;
  const back = (p: Spot): number =>
    ((tip.x - p.x) * (tip.x - from.x) + (tip.y - p.y) * (tip.y - from.y)) / long;
  const ends = c.slice(2).filter((p) => apart(p, tip) > long * 0.1);
  const [a, b] = [Math.min(...ends.map(side)), Math.max(...ends.map(side))];
  if (ends.length < 2 || a > -long * 0.05 || b < long * 0.05 || ends.some((p) => back(p) < 0)) return null;
  const head = ends.reduce((s, p) => s + apart(p, tip), 0) / ends.length;
  if (head > long * 0.7) return null;
  const angle = Math.atan2(from.y - tip.y, from.x - tip.x);
  const wing = (turn: number): Spot => ({
    x: tip.x + head * Math.cos(angle + turn),
    y: tip.y + head * Math.sin(angle + turn),
  });
  return [from, tip, wing(0.6), tip, wing(-0.6)];
}
