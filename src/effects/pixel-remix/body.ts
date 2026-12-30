import type { Mask, Point } from '../../shared/ml-protocol';
import type { PosePoint } from '../types';

/**
 * Where the user's body is: the middle between the shoulders in heights of the picture, the width of the
 * shoulders, and how far they lean, in radians. The grid is fixed to this, never to the screen.
 */
export interface Body {
  x: number;
  y: number;
  scale: number;
  tilt: number;
}
/** The grid: its middle and its side, in the body's own measure. */
export interface Grid {
  x: number;
  y: number;
  side: number;
}

const [NOSE, LEFT, RIGHT] = [0, 11, 12];
/** Landmarks below this are guesses. */
const SURE = 0.5;

/** From the shoulders, or null when they are not both seen. */
export function bodyOf(pose: readonly PosePoint[] | null, aspect: number): Body | null {
  const [nose, a, b] = [pose?.[NOSE], pose?.[LEFT], pose?.[RIGHT]];
  if (!nose || !a || !b || Math.min(a.visible, b.visible) < SURE) return null;
  // Whoever turns their back has their left shoulder on the other side.
  const [l, r] = a.x < b.x ? [a, b] : [b, a];
  const [dx, dy] = [(r.x - l.x) * aspect, r.y - l.y];
  const [x, y] = [((l.x + r.x) / 2) * aspect, (l.y + r.y) / 2];
  // Turning sideways makes the shoulders narrow, but not the head less high above them.
  const neck = Math.hypot(nose.x * aspect - x, nose.y - y);
  const scale = Math.max(Math.hypot(dx, dy), nose.visible < SURE ? 0 : neck * 1.1);
  return scale < 0.02 ? null : { x, y, scale, tilt: Math.atan2(dy, dx) };
}

const [LEFT_EAR, RIGHT_EAR] = [7, 8];
/** A head is about this much wider than it is high from the eyes to the mouth. */
const WIDE = 2.2;

/** The same for the head alone: the middle between the ears, and the distance between them. */
export function headOf(pose: readonly PosePoint[] | null, aspect: number): Body | null {
  const [nose, a, b] = [pose?.[NOSE], pose?.[LEFT_EAR], pose?.[RIGHT_EAR]];
  if (!nose || !a || !b || nose.visible < SURE) return null;
  const between = (i: number, j: number): Point => {
    const [p, q] = [pose![i]!, pose![j]!];
    return [((p.x + q.x) / 2) * aspect, (p.y + q.y) / 2];
  };
  const [l, r] = a.x < b.x ? [a, b] : [b, a];
  const [dx, dy] = [(r.x - l.x) * aspect, r.y - l.y];
  const [eyes, mouth] = [between(2, 5), between(9, 10)];
  const down = [mouth[0] - eyes[0], mouth[1] - eyes[1]] as const;
  // From the side the ears are close together, and only the height of the face still tells its size.
  const scale = Math.max(Math.hypot(dx, dy), Math.hypot(...down) * WIDE);
  const [x, y] = between(LEFT_EAR, RIGHT_EAR);
  return scale < 0.02 ? null : { x, y, scale, tilt: Math.atan2(-down[0], down[1]) };
}

/** Without landmarks: from the outline of the user alone. */
export function bodyFromMask({ area, middle }: Outline): Body | null {
  return area < 0.005 ? null : { x: middle[0], y: middle[1], scale: Math.sqrt(area) * 0.75, tilt: 0 };
}

/** Nose, shoulders, elbows and wrists, as far as they are seen. */
export const partsOf = (pose: readonly PosePoint[] | null): Point[] =>
  [NOSE, LEFT, RIGHT, 13, 14, 15, 16].flatMap((i): Point[] => {
    const p = pose?.[i];
    return p && p.visible > SURE ? [[p.x, p.y]] : [];
  });

export const toBody = ({ x, y, scale, tilt }: Body, [px, py]: Point): Point => {
  const [dx, dy, c, s] = [(px - x) / scale, (py - y) / scale, Math.cos(tilt), Math.sin(tilt)];
  return [dx * c + dy * s, dy * c - dx * s];
};

/** The user's outline in heights of the picture. */
export interface Outline {
  area: number;
  middle: Point;
  /** Left, top, right, bottom. */
  box: [number, number, number, number];
}

const PERSON = 128;
/** Landmarks on less than this share of the largest part are on a speck of noise. */
const SPECK = 0.02;
/** A part this large, compared with the user, is somebody else. A smaller one is the user's hand, beside them. */
const PERSON_SIZE = 0.15;

/**
 * Finds the user among the people in view: all that has one of their landmarks, or else the largest. A hand or a
 * cup before the neck cuts them into several parts. The mask comes back with two values for each pixel: the user,
 * and others.
 */
export function theUser(
  mask: Mask,
  points: readonly Point[],
): { data: Uint8Array<ArrayBuffer>; others: boolean; outline: Outline } {
  const { data, width, height } = mask;
  const group = new Uint16Array(data.length);
  const sizes = [0];
  const stack: number[] = [];
  for (let i = 0; i < data.length; i++) {
    if (group[i] || data[i]! < PERSON || sizes.length > 60_000) continue;
    const id = sizes.length;
    let n = 0;
    group[i] = id;
    stack.push(i);
    while (stack.length) {
      const p = stack.pop()!;
      n++;
      const x = p % width;
      for (const q of [x > 0 ? p - 1 : -1, x < width - 1 ? p + 1 : -1, p - width, p + width])
        if (q >= 0 && q < data.length && !group[q] && data[q]! >= PERSON) {
          group[q] = id;
          stack.push(q);
        }
    }
    sizes.push(n);
  }
  const user = new Set<number>();
  for (const [px, py] of points) {
    const [hx, hy] = [Math.round(px * width), Math.round(py * height)];
    if (hx < 0 || hx >= width || hy < 0 || hy >= height) continue;
    // The landmark may lie just beside the mask.
    const near = (d: number): number => group[Math.min(height - 1, hy + d) * width + hx] ?? 0;
    const found = near(0) || near(4) || near(12);
    if (found) user.add(found);
  }
  const largest = sizes.indexOf(Math.max(...sizes));
  const size = (): number => [...user].reduce((n, id) => n + sizes[id]!, 0);
  // Landmarks on a speck of noise only.
  if (size() <= sizes[largest]! * SPECK) {
    user.clear();
    if (largest) user.add(largest);
  }
  const outline: Outline = { area: 0, middle: [0, 0], box: [Infinity, Infinity, 0, 0] };
  const least = size() * PERSON_SIZE;
  const isOther = sizes.map((v, id) => id > 0 && !user.has(id) && v >= least);
  const others = isOther.includes(true);
  const out = new Uint8Array(data.length * 2);
  for (let i = 0; i < data.length; i++) out[i * 2 + (isOther[group[i]!] ? 1 : 0)] = data[i]!;
  let n = 0;
  if (user.size)
    for (let i = 0; i < group.length; i++) {
      if (!user.has(group[i]!)) continue;
      const [x, y] = [(i % width) / height, Math.floor(i / width) / height];
      n++;
      outline.middle = [outline.middle[0] + x, outline.middle[1] + y];
      const { box } = outline;
      outline.box = [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)];
    }
  if (n) outline.middle = [outline.middle[0] / n, outline.middle[1] / n];
  outline.area = n / height ** 2;
  return { data: out, others, outline };
}
