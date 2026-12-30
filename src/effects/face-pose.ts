import type { Expressions, FaceResult } from '../shared/ml-protocol';
import canonical from '../pipeline/face-mesh.json' with { type: 'json' };

/** The model's face: 468 corners in centimetres, x right, y up, z towards the camera, and its triangles. */
export const CANONICAL = Float32Array.from(canonical.points);
export const TRIANGLES = Uint16Array.from(canonical.triangles);
export const LANDMARKS = 478;

/** Where the head is: point = origin + scale * (x*right + y*up + z*front), in heights of the picture. */
export interface Pose {
  right: Vec3;
  up: Vec3;
  /** Out of the face. Its z is negative when it looks at the camera. */
  front: Vec3;
  /** Heights of the picture per centimetre. */
  scale: number;
  origin: Vec3;
}
export type Vec3 = [number, number, number];

/** A head that looks straight at the camera. */
export const UPRIGHT: Pose = {
  right: [1, 0, 0],
  up: [0, -1, 0],
  front: [0, 0, -1],
  scale: 0.02,
  origin: [0.9, 0.4, 0],
};

export interface Face {
  /**
   * 478 landmarks in heights of the picture: x runs from 0 to the aspect ratio, y down, and z away from the
   * camera.
   */
  points: Float32Array;
  pose: Pose;
  /** 0..1 each, set to the user's own face by the calibration. */
  expressions: Expressions;
  /** 0..1: how far the face is visible: less while it comes or goes, and 0 for an invisible person. */
  shown: number;
}

/** Points that hardly move when somebody talks: forehead, temples, nose, eye corners, cheekbones. */
const RIGID = [
  10, 151, 9, 8, 168, 6, 197, 195, 5, 4, 1, 2, 33, 133, 362, 263, 234, 454, 127, 356, 93, 323, 132, 361, 54,
  284, 21, 251, 162, 389, 67, 297, 109, 338, 50, 280, 117, 346,
];

/**
 * The turn, size and place that fit the model's face to the landmarks best (Horn's method). `before` is the
 * last answer, which makes this one converge at once.
 */
export function fitPose(points: Float32Array): Pose {
  const n = RIGID.length;
  const a: Vec3 = [0, 0, 0];
  const b: Vec3 = [0, 0, 0];
  // In the picture's axes the model's y and z point the other way.
  const from = (i: number, k: number): number => CANONICAL[i * 3 + k]! * (k ? -1 : 1);
  const to = (i: number, k: number): number => points[i * 3 + k]!;
  for (const i of RIGID)
    for (let k = 0; k < 3; k++) {
      a[k]! += from(i, k) / n;
      b[k]! += to(i, k) / n;
    }
  const s = new Float64Array(9);
  let [size, wide] = [0, 0];
  for (const i of RIGID)
    for (let k = 0; k < 3; k++) {
      const p = from(i, k) - a[k]!;
      size += p * p;
      wide += (to(i, k) - b[k]!) ** 2;
      for (let j = 0; j < 3; j++) s[k * 3 + j]! += p * (to(i, j) - b[j]!);
    }
  const [xx, xy, xz, yx, yy, yz, zx, zy, zz] = s as unknown as number[] as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const m = [
    [xx + yy + zz, yz - zy, zx - xz, xy - yx],
    [yz - zy, xx - yy - zz, xy + yx, zx + xz],
    [zx - xz, xy + yx, yy - xx - zz, yz + zy],
    [xy - yx, zx + xz, yz + zy, zz - xx - yy],
  ];
  // The largest eigenvector, by repeated multiplication. The shift makes the largest one win.
  const shift = Math.sqrt(size * wide) * 1.5 + 1e-9;
  let q = [1, 0, 0, 0];
  for (let step = 0; step < 60; step++) {
    const next = m.map((row, i) => row.reduce((sum, v, j) => sum + v * q[j]!, shift * q[i]!));
    const length = Math.hypot(...next) || 1;
    q = next.map((v) => v / length);
  }
  const [w, x, y, z] = q as [number, number, number, number];
  const columns: [Vec3, Vec3, Vec3] = [
    [1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)],
    [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)],
    [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)],
  ];
  const scale = Math.sqrt(wide / size);
  const origin = b.map((v, k) => v - scale * columns.reduce((sum, c, j) => sum + c[k]! * a[j]!, 0)) as Vec3;
  const back = (v: Vec3): Vec3 => v.map((c) => -c) as Vec3;
  return { right: columns[0], up: back(columns[1]), front: back(columns[2]), scale, origin };
}

/** A point given in centimetres on the model's head, in heights of the picture. */
export const onHead = ({ right, up, front, scale, origin }: Pose, [x, y, z]: Vec3): Vec3 =>
  origin.map((o, k) => o + scale * (right[k]! * x + up[k]! * y + front[k]! * z)) as Vec3;

export const landmark = (f: Pick<Face, 'points'>, i: number): Vec3 => [
  f.points[i * 3]!,
  f.points[i * 3 + 1]!,
  f.points[i * 3 + 2]!,
];

/** The same face, moved and resized with the picture around it. */
export function moved(f: Face, k: number, by: [number, number]): Face {
  const points = f.points.map((v, i) => v * k + (i % 3 === 2 ? 0 : by[i % 3]!));
  const [x, y, z] = f.pose.origin;
  return {
    ...f,
    points,
    pose: { ...f.pose, scale: f.pose.scale * k, origin: [x * k + by[0], y * k + by[1], z * k] },
  };
}

/** One-Euro smoothing for all landmarks at once: steady while still, and quick to follow. */
export class PointFilter {
  private last: Float32Array | null = null;
  private speed = new Float32Array(0);

  /** `size` is that of the face, since a near face also trembles more. */
  next(points: Float32Array, size: number, dt: number): Float32Array {
    const { last } = this;
    if (last?.length !== points.length || dt <= 0) {
      this.speed = new Float32Array(points.length);
      return (this.last = points.slice());
    }
    const blend = (cutoff: number): number => 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));
    const steady = blend(1);
    for (let i = 0; i < points.length; i++) {
      const now = (points[i]! - last[i]!) / dt / size;
      const speed = (this.speed[i]! += (now - this.speed[i]!) * steady);
      // Depth is a guess of the model and trembles most.
      last[i]! += (points[i]! - last[i]!) * blend((i % 3 === 2 ? 1 : 2.5) + 14 * Math.abs(speed));
    }
    return last.slice();
  }

  reset(): void {
    this.last = null;
  }
}

/** The model's answer in heights of the picture. */
export function toHeights({ points }: FaceResult, aspect: number): Float32Array {
  return points.map((v, i) => (i % 3 === 1 ? v : v * aspect));
}
