import { CANONICAL, LANDMARKS } from '../src/effects/face-pose';
import type { Expressions, FaceResult } from '../src/shared/ml-protocol';

const ASPECT = 16 / 9;
interface Head {
  x?: number;
  y?: number;
  scale?: number;
  yaw?: number;
  pitch?: number;
  roll?: number;
}
/** What the face model would answer for a head like this. Positions are in heights of the picture. */
export function faceResult(
  { x = ASPECT / 2, y = 0.45, scale = 0.02, yaw = 0, pitch = 0, roll = 0 }: Head = {},
  expressions: Partial<Expressions> = {},
): FaceResult {
  const [cy, sy, cp, sp, cr, sr] = [yaw, pitch, roll].flatMap((a) => [Math.cos(a), Math.sin(a)]) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const points = new Float32Array(LANDMARKS * 3);
  for (let i = 0; i < LANDMARKS; i++) {
    // The irises, which the mesh does not have, look straight ahead.
    const side = i < 473 ? -1 : 1;
    const [px, py, pz] = i < 468 ? CANONICAL.subarray(i * 3, i * 3 + 3) : [side * 3.15, 2.65, 3.7];
    const [a, d] = [px! * cy + pz! * sy, pz! * cy - px! * sy];
    const [b, e] = [py! * cp + d * sp, d * cp - py! * sp];
    points[i * 3] = (x + scale * (a * cr - b * sr)) / ASPECT;
    points[i * 3 + 1] = y - scale * (a * sr + b * cr);
    points[i * 3 + 2] = (-scale * e) / ASPECT;
  }
  return {
    points,
    expressions: {
      blinkLeft: 0,
      blinkRight: 0,
      jaw: 0,
      brow: 0,
      smile: 0,
      pucker: 0,
      funnel: 0,
      ...expressions,
    },
  };
}
