import { onHead, type Pose } from '../effects/face-pose';
import type { FoundHand, GestureResult, Limb, Point, Point3 } from '../shared/ml-protocol';

/** How a webcam sees: the distance, in heights of the picture, at which something looks as large as it is. */
const FOCAL = 1.27;
/** An average body, in metres. The shoulders are measured from the middle of the head. */
const SHOULDER = { across: 0.175, down: 0.2, back: 0.03 };
const UPPER = 0.29;
const LOWER = 0.26;
/** How far in front of or behind the face a hand can be believed to be. */
const NEAR = [-0.1, 0.5] as const;

/** Half the width of a head and a bit, and from its middle to the chin, in metres. */
const BESIDE = 0.12;
const CHIN = 0.12;
/** A hand this far past the middle, in metres, reaches across. */
const ACROSS = 0.05;

type V = Point3;
const add = (a: V, b: V, k = 1): V => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const times = (a: V, k: number): V => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: V, b: V): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: V): V => times(a, 1 / (Math.hypot(...a) || 1));
const clamp = (v: number, [low, high]: readonly [number, number]): number => Math.min(high, Math.max(low, v));

/** Bend of the three joints of each finger, thumb first, in radians. A straight finger is 0. */
function curls(at: (i: number) => V): number[] {
  const out: number[] = [];
  for (let finger = 0; finger < 5; finger++)
    for (let joint = 0; joint < 3; joint++) {
      const i = finger * 4 + 1 + joint;
      const before = joint ? add(at(i), at(i - 1), -1) : add(at(i), at(0), -1);
      const after = add(at(i + 1), at(i), -1);
      const angle = Math.acos(clamp(dot(unit(before), unit(after)), [-1, 1]));
      // Even a flat hand is not quite straight.
      out.push(Math.max(0, angle - 0.2));
    }
  return out;
}

/**
 * Works out both arms from where the hands and the head are. In a call the elbows are mostly below the
 * picture, where a body recogniser only guesses. An arm of known length leaves little doubt about them.
 */
export function readArms(hands: FoundHand[], head: Pose, aspect: number): [Limb | null, Limb | null] {
  const perMetre = head.scale * 100;
  const distance = FOCAL / perMetre;
  const [hx, hy] = onHead(head, [0, 0, -6]);
  const middle: V = [(hx - aspect / 2) / perMetre, (0.5 - hy) / perMetre, 0];
  const [left, right] = (['left', 'right'] as const).map((side): Limb | null => {
    const hand = hands.find((h) => h.side === side);
    if (hand?.points.length !== 21 || hand.world.length !== 21) return null;
    const out = side === 'left' ? 1 : -1;
    const at = (i: number): V => [hand.world[i]![0], -hand.world[i]![1], -hand.world[i]![2]];
    // The hand looks this large, so it is this far away.
    let [seen, real] = [0, 0];
    const mean = (of: (i: number) => number): number =>
      Array.from({ length: 21 }, (_, i) => of(i)).reduce((a, b) => a + b, 0) / 21;
    const flat = [
      mean((i) => hand.points[i]![0] * aspect),
      mean((i) => hand.points[i]![1]),
      mean((i) => at(i)[0]),
      mean((i) => at(i)[1]),
    ] as const;
    for (let i = 0; i < 21; i++) {
      seen += (hand.points[i]![0] * aspect - flat[0]) ** 2 + (hand.points[i]![1] - flat[1]) ** 2;
      real += (at(i)[0] - flat[2]) ** 2 + (at(i)[1] - flat[3]) ** 2;
    }
    const size = Math.sqrt(seen / Math.max(1e-9, real));
    const z = clamp(distance - FOCAL / size, NEAR);
    const scale = FOCAL / (distance - z);
    const wrist: V = [
      (hand.points[0]![0] * aspect - aspect / 2) / scale,
      (0.5 - hand.points[0]![1]) / scale,
      z,
    ];
    const shoulder = add(middle, [out * SHOULDER.across, -SHOULDER.down, -SHOULDER.back]);
    const reach = add(wrist, shoulder, -1);
    const far = clamp(Math.hypot(...reach), [0.12, (UPPER + LOWER) * 0.985]);
    const way = unit(reach);
    // Elbows hang down, and go out to the side as the hand goes up.
    const high = clamp((reach[1] + 0.1) / 0.4, [0, 1]);
    const hint: V = [out * (0.35 + 0.9 * high), -1 + 0.6 * high, -0.25];
    const off = unit(add(hint, way, -dot(hint, way)));
    const along = (UPPER ** 2 - LOWER ** 2 + far ** 2) / (2 * far);
    const elbow = add(times(way, along), off, Math.sqrt(Math.max(0, UPPER ** 2 - along ** 2)));
    const palm = cross(add(at(5), at(0), -1), add(at(17), at(0), -1));
    return {
      upper: unit(elbow),
      lower: unit(add(times(way, far), elbow, -1)),
      beside: out * (wrist[0] - middle[0]) > BESIDE,
      high: wrist[1] > middle[1] - CHIN,
      across: out * (wrist[0] - middle[0]) < -ACROSS,
      hand: {
        fingers: unit(add(at(9), at(0), -1)),
        palm: unit(times(palm, side === 'right' ? 1 : -1)),
        curls: curls(at),
      },
    };
  });
  return [left ?? null, right ?? null];
}

/** Without an answer for this long, a hand is gone. Until then it stays where it was. */
const LOST_MS = 300;
/** In heights of the picture: a hand this close to where one was is the same one. */
const SAME = 0.3;
/** So many answers in favour of one side are remembered. */
const SURE = 4;

interface Followed {
  hand: FoundHand;
  at: number;
  /** Above 0: more answers said left than right. */
  left: number;
}

/**
 * Remembers which hand is which. The recogniser mixes them up for a moment when a hand turns or is blurred,
 * and an arm would then jump to the other side.
 */
export class HandSides {
  private hands: Followed[] = [];

  update({ hands, world, sides }: Omit<GestureResult, 'hits'>, aspect: number, now: number): void {
    const wrist = (h: Point[]): Point => h[0] ?? [0, 0];
    const before = this.current(now);
    const next = hands.map((points, i): Followed => {
      const [x, y] = wrist(points);
      const far = (f: Followed): number => {
        const [fx, fy] = wrist(f.hand.points);
        return Math.hypot((fx - x) * aspect, fy - y);
      };
      const known = before.filter((f) => far(f) < SAME).sort((a, b) => far(a) - far(b))[0];
      if (known) before.splice(before.indexOf(known), 1);
      const vote = (known?.left ?? 0) + (sides[i] === 'left' ? 1 : -1);
      const left = Math.min(SURE, Math.max(-SURE, vote));
      // A draw changes nothing.
      const side = left ? (left > 0 ? 'left' : 'right') : (known?.hand.side ?? 'left');
      return { hand: { points, world: world[i] ?? [], side }, at: now, left };
    });
    const [a, b] = next;
    if (a && b && a.hand.side === b.hand.side) {
      // Nobody has two left hands. The user faces the camera, so their left one is further right.
      const [l, r] = wrist(a.hand.points)[0] > wrist(b.hand.points)[0] ? [a, b] : [b, a];
      l.hand.side = 'left';
      r.hand.side = 'right';
    }
    this.hands = [...next, ...before.filter((f) => !next.some((n) => n.hand.side === f.hand.side))];
  }

  /** What is still believed to be there. */
  private current(now: number): Followed[] {
    return this.hands.filter((f) => now - f.at < LOST_MS);
  }

  found(now: number): FoundHand[] {
    return this.current(now).map((f) => f.hand);
  }
}
