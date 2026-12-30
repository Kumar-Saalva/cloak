import type { PosePoint } from '../src/effects/types';
import type { SeenHand } from '../src/effects/pen';
import type { Point, Point3 } from '../src/shared/ml-protocol';

/** Made-up landmarks, as the models would give them. `size` = wrist to middle knuckle, in picture heights. */
const ASPECT = 16 / 9;
function shape(at: Point, size: number, reach: [index: number, others: number]): Point[] {
  const p = (x: number, y: number): Point => [at[0] + (x * size) / ASPECT, at[1] + y * size];
  const finger = (x: number, stretch: number): Point[] => [
    p(x, -1),
    p(x, -1.45),
    p(x, -1.45 + (stretch ? -0.3 : 0.35)),
    p(x, stretch ? -2 : -0.8),
  ];
  return [
    p(0, 0),
    ...[p(0.35, -0.3), p(0.55, -0.6), p(0.65, -0.85), p(0.7, -1.1)],
    ...finger(0.25, reach[0]),
    ...finger(0, reach[1]),
    ...finger(-0.22, reach[1]),
    ...finger(-0.42, reach[1]),
  ];
}
export const hand = (at: Point, size = 0.12): Point[] => shape(at, size, [1, 1]);
export const fist = (at: Point, size = 0.12): Point[] => shape(at, size, [0, 0]);
/** `at` is the finger tip here. */
export const point = (at: Point, size = 0.12): Point[] =>
  shape([at[0] - (0.25 * size) / ASPECT, at[1] + 2 * size], size, [1, 0]);

/** Like `point`, with the index finger curled; 0 = straight, 1 = bent double. `at` = where the tip would be. */
export function curl(at: Point, bend: number, size = 0.12): Point[] {
  const points = point(at, size);
  const base = points[5] as Point;
  // Three equal bones, each turned further than the one before.
  let [x, y, turn] = [base[0] * ASPECT, base[1], 0];
  for (let i = 6; i <= 8; i++) {
    x += Math.sin(turn) * size * 0.33;
    y -= Math.cos(turn) * size * 0.33;
    points[i] = [x / ASPECT, y];
    turn += bend * 1.6;
  }
  return points;
}

/** With its shape in space: flat, facing the camera. */
export const seen = (points: Point[]): SeenHand => ({
  points,
  world: points.map(([x, y]): Point3 => [x * ASPECT * 0.7, y * 0.7, 0]),
});

/** Two hands whose index tips and thumb tips meet around `at`. */
export function heart(at: Point, size = 0.12): Point[][] {
  return [-1, 1].map((side) => {
    const points = hand([at[0] + (side * 1.4 * size) / ASPECT, at[1] + size], size);
    points[8] = [at[0] + (side * 0.05 * size) / ASPECT, at[1] - 0.4 * size];
    points[4] = [at[0] + (side * 0.05 * size) / ASPECT, at[1] + 0.6 * size];
    return points;
  });
}

/** 33 body landmarks of someone sitting in the middle. */
export function person({ raised = false } = {}): PosePoint[] {
  const all = Array.from({ length: 33 }, (): PosePoint => ({ x: 0.5, y: 0.3, visible: 0.95 }));
  const put = (i: number, x: number, y: number): void => void (all[i] = { x, y, visible: 0.95 });
  put(7, 0.54, 0.3);
  put(8, 0.46, 0.3);
  put(11, 0.6, 0.55);
  put(12, 0.4, 0.55);
  put(13, 0.64, 0.8);
  put(14, 0.34, raised ? 0.5 : 0.8);
  put(15, 0.58, 0.9);
  put(16, 0.33, raised ? 0.25 : 0.9);
  for (const i of [17, 19, 21]) put(i, 0.57, 0.93);
  for (const i of [18, 20, 22]) put(i, 0.33, raised ? 0.2 : 0.93);
  for (const i of [23, 24]) put(i, i === 23 ? 0.57 : 0.43, 1.1);
  return all;
}
