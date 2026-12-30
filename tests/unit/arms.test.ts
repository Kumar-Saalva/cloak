import { describe, expect, it } from 'vitest';
import { UPRIGHT, type Pose } from '../../src/effects/face-pose';
import { HandSides, readArms } from '../../src/pipeline/arms';
import type { FoundHand, Point, Point3 } from '../../src/shared/ml-protocol';

const ASPECT = 16 / 9;
const FOCAL = 1.27;
/** A head in the middle, 0.6 m away. */
const HEAD: Pose = { ...UPRIGHT, scale: FOCAL / 60, origin: [ASPECT / 2, 0.4, 0] };

/** A left hand with its fingers up and its palm to the camera, in metres from the wrist: right, down, away. */
function flat(curled = false): Point3[] {
  const points: Point3[] = [[0, 0, 0]];
  // Of a left hand held up to the camera the thumb is on the picture's left.
  const roots = [-0.03, -0.025, 0, 0.02, 0.04];
  for (const x of roots) {
    const [base, bone] = x === -0.03 ? [0.03, 0.03] : [0.09, 0.028];
    points.push([x, -base, 0]);
    // A fist: up, then towards the camera, then down again.
    const steps: Point3[] = curled
      ? [
          [0, -0.004, -bone],
          [0, bone, -0.004],
          [0, 0.004, bone],
        ]
      : [
          [0, -bone, 0],
          [0, -bone, 0],
          [0, -bone, 0],
        ];
    for (const s of steps) {
      const last = points.at(-1)!;
      points.push([last[0] + s[0], last[1] + s[1], last[2] + s[2]]);
    }
  }
  return points;
}

/** The same hand as the camera sees it, with the wrist at this place in metres from the middle of the picture. */
function seen([x, y, near]: Point3, side: FoundHand['side'], curled = false): FoundHand {
  const mirror = side === 'left' ? 1 : -1;
  const world = flat(curled).map(([a, b, c]): Point3 => [a * mirror, b, c]);
  const k = FOCAL / (0.6 - near);
  const points = world.map(([a, b]): Point => [0.5 + ((x + a) * k) / ASPECT, 0.5 + (-y + b) * k]);
  return { points, world, side };
}

describe('arms from hands', () => {
  it('raises the arm whose hand is up, and leaves the other one alone', () => {
    const [left, right] = readArms([seen([0.3, 0, 0.05], 'left')], HEAD, ASPECT);
    expect(right).toBeNull();
    // The elbow is lower than the shoulder and further out, and the lower arm points up.
    expect(left!.upper[1]).toBeLessThan(0);
    expect(left!.upper[0]).toBeGreaterThan(0);
    expect(left!.lower[1]).toBeGreaterThan(0.5);
    expect(left).toMatchObject({ beside: true, high: true, across: false });
  });

  it('is the same for the other side, mirrored', () => {
    const [left] = readArms([seen([0.3, 0, 0.05], 'left')], HEAD, ASPECT);
    const [, right] = readArms([seen([-0.3, 0, 0.05], 'right')], HEAD, ASPECT);
    for (const part of ['upper', 'lower'] as const) {
      expect(right![part][0]).toBeCloseTo(-left![part][0], 5);
      expect(right![part][1]).toBeCloseTo(left![part][1], 5);
      expect(right![part][2]).toBeCloseTo(left![part][2], 5);
    }
    expect(right!.hand.palm[2]).toBeCloseTo(left!.hand.palm[2], 5);
  });

  it('knows an arm that reaches across the body', () => {
    const across = (x: number): boolean => readArms([seen([x, 0, 0.1], 'left')], HEAD, ASPECT)[0]!.across;
    // A hand at the nose is not across yet.
    expect([0.3, 0, -0.2].map(across)).toEqual([false, false, true]);
  });

  it('sees which way the palm and the fingers point', () => {
    const [left] = readArms([seen([0.3, 0, 0.05], 'left')], HEAD, ASPECT);
    expect(left!.hand.fingers[1]).toBeGreaterThan(0.95);
    expect(left!.hand.palm[2]).toBeGreaterThan(0.95);
  });

  it('bends the fingers of a fist and not those of a flat hand', () => {
    const bend = (curled: boolean): number[] =>
      readArms([seen([0.3, 0, 0.05], 'left', curled)], HEAD, ASPECT)[0]!.hand.curls.slice(3);
    expect(Math.max(...bend(false))).toBeLessThan(0.3);
    expect(Math.min(...bend(true))).toBeGreaterThan(1);
  });

  it('reaches forward when the hand is close to the camera', () => {
    const forward = (near: number): number => {
      const [left] = readArms([seen([0.2, -0.15, near], 'left')], HEAD, ASPECT);
      return left!.upper[2] + left!.lower[2];
    };
    expect(forward(0.3)).toBeGreaterThan(forward(0) + 0.5);
  });

  it('stays sane for a hand that is out of reach or has no depth', () => {
    const odd = [
      seen([2, 1.5, 0], 'left'),
      { ...seen([0, 0, 0], 'right'), world: flat().map((): Point3 => [0, 0, 0]) },
    ];
    for (const limb of readArms(odd, HEAD, ASPECT))
      for (const v of [...limb!.upper, ...limb!.lower, ...limb!.hand.curls])
        expect(Number.isFinite(v)).toBe(true);
    expect(readArms([{ points: [], world: [], side: 'left' }], HEAD, ASPECT)).toEqual([null, null]);
  });
});

describe('which hand is which', () => {
  const at = (x: number, y = 0.5): Point[] => Array.from({ length: 21 }, (): Point => [x, y]);
  const answer = (...list: [x: number, side: FoundHand['side']][]) => ({
    hands: list.map(([x]) => at(x)),
    world: list.map(() => flat()),
    sides: list.map(([, side]) => side),
  });
  const sides = (h: HandSides, now: number): string[] =>
    h
      .found(now)
      .map((f) => f.side)
      .sort();

  it('does not swap sides for one wrong answer, but does for many', () => {
    const h = new HandSides();
    for (let t = 0; t < 5; t++) h.update(answer([0.7, 'left']), ASPECT, t * 60);
    h.update(answer([0.72, 'right']), ASPECT, 300);
    expect(sides(h, 300)).toEqual(['left']);
    for (let t = 0; t < 8; t++) h.update(answer([0.72, 'right']), ASPECT, 360 + t * 60);
    expect(sides(h, 780)).toEqual(['right']);
  });

  it('never has two left hands', () => {
    const h = new HandSides();
    h.update(answer([0.3, 'left'], [0.8, 'left']), ASPECT, 0);
    const found = h.found(0);
    expect(found.find((f) => f.side === 'left')!.points[0]![0]).toBe(0.8);
    expect(found.find((f) => f.side === 'right')!.points[0]![0]).toBe(0.3);
  });

  it('keeps a hand that is lost for a moment, and lets go of one that has left', () => {
    const h = new HandSides();
    h.update(answer([0.3, 'right'], [0.8, 'left']), ASPECT, 0);
    h.update(answer([0.8, 'left']), ASPECT, 100);
    expect(sides(h, 200)).toEqual(['left', 'right']);
    h.update(answer([0.8, 'left']), ASPECT, 350);
    expect(sides(h, 350)).toEqual(['left']);
    expect(sides(h, 700)).toEqual([]);
  });
});
