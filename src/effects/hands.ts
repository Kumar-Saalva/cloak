import type { Point } from '../shared/ml-protocol';

/** Distance in units of the picture's height. */
export const distance = (a: Point | undefined, b: Point | undefined, aspect: number): number =>
  a && b ? Math.hypot((a[0] - b[0]) * aspect, a[1] - b[1]) : 0;

/** From the wrist to the base of the middle finger: a measure of how near the hand is. */
export const handSize = (hand: Point[], aspect: number): number => distance(hand[0], hand[9], aspect);

/** Finger tips and the joints two below them, without the thumb. */
const FINGERS = [
  [8, 6],
  [12, 10],
  [16, 14],
  [20, 18],
] as const;
/** Whether each finger is stretched: its tip is clearly further from the wrist than its middle joint. */
export function stretched(hand: Point[], aspect: number): boolean[] {
  return FINGERS.map(
    ([tip, joint]) => distance(hand[0], hand[tip], aspect) > distance(hand[0], hand[joint], aspect) * 1.12,
  );
}

export const isFist = (hand: Point[], aspect: number): boolean => !stretched(hand, aspect).includes(true);

/** Both index tips touch, and so do both thumb tips below them, with room between: a heart. */
export function isHeart(hands: Point[][], aspect: number): boolean {
  const [a, b] = hands;
  if (!a || !b) return false;
  const size = (handSize(a, aspect) + handSize(b, aspect)) / 2;
  const [ia, ib, ta, tb] = [a[8], b[8], a[4], b[4]];
  if (!size || !ia || !ib || !ta || !tb) return false;
  const near = size * 0.45;
  return (
    distance(ia, ib, aspect) < near &&
    distance(ta, tb, aspect) < near &&
    (ta[1] + tb[1]) / 2 - (ia[1] + ib[1]) / 2 > size * 0.45
  );
}

export const middle = (points: Point[]): Point => [
  points.reduce((s, p) => s + p[0], 0) / Math.max(1, points.length),
  points.reduce((s, p) => s + p[1], 0) / Math.max(1, points.length),
];

/**
 * One-Euro filter (Casiez et al., 2012): smooths a slow signal strongly and a fast one hardly at all,
 * so points neither tremble nor lag behind.
 */
export class OneEuro {
  private value: number | null = null;
  private speed = 0;

  constructor(
    private readonly minCutoff = 1.5,
    private readonly beta = 12,
  ) {}

  next(x: number, dt: number): number {
    if (this.value === null || dt <= 0) return (this.value ??= x);
    const alpha = (cutoff: number): number => 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));
    this.speed += ((x - this.value) / dt - this.speed) * alpha(1);
    this.value += (x - this.value) * alpha(this.minCutoff + this.beta * Math.abs(this.speed));
    return this.value;
  }
}

/** Smooths sets of landmarks. Hands keep their filters as they move, whatever order the model gives. */
export class HandFilter {
  private hands: { at: Point; filters: OneEuro[] }[] = [];

  next(found: Point[][], dt: number): Point[][] {
    const free = [...this.hands];
    this.hands = [];
    return found.map((points) => {
      const at = points[0] ?? [0, 0];
      const i = free.findIndex((h) => Math.hypot(h.at[0] - at[0], h.at[1] - at[1]) < 0.15);
      const hand = free.splice(i, i < 0 ? 0 : 1)[0] ?? {
        at,
        filters: Array.from({ length: points.length * 2 }, () => new OneEuro()),
      };
      hand.at = at;
      this.hands.push(hand);
      return points.map(([x, y], k): Point => [
        hand.filters[k * 2]?.next(x, dt) ?? x,
        hand.filters[k * 2 + 1]?.next(y, dt) ?? y,
      ]);
    });
  }
}

/**
 * The energy ball: hands held together charge it, and pushing them towards the camera, which makes
 * them look bigger, releases it.
 */
export class Energy {
  charge = 0;
  at: Point = [0.5, 0.5];
  /** Seconds since the release, or null. */
  fired: number | null = null;
  private size = 0;
  private lostFor = 0;

  update(hands: Point[][], aspect: number, dt: number): void {
    if (this.fired !== null) {
      this.fired += dt;
      if (this.fired > 1.4) this.fired = null;
      return;
    }
    const [a, b] = hands;
    const size = a && b ? (handSize(a, aspect) + handSize(b, aspect)) / 2 : 0;
    const together = a && b && distance(a[0], b[0], aspect) < size * 2.6;
    if (!together) {
      // The model often loses one of two hands that touch, so give it a moment.
      this.lostFor += dt;
      if (this.lostFor > 0.4) this.charge = Math.max(0, this.charge - dt * 2);
      if (!this.charge) this.size = 0;
      return;
    }
    this.lostFor = 0;
    const [ma, mb] = [middle(a), middle(b)];
    this.at = [(ma[0] + mb[0]) / 2, (ma[1] + mb[1]) / 2];
    this.size ||= size;
    if (this.charge > 0.5 && size > this.size * 1.3) {
      this.fired = 0;
      this.charge = 0;
      this.size = 0;
      return;
    }
    this.charge = Math.min(1, this.charge + dt / 1.2);
    // Follows slowly, so only a push counts, not leaning in.
    this.size += (size - this.size) * Math.min(1, dt * 0.7);
  }
}
