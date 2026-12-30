import { describe, expect, it } from 'vitest';
import { headAt } from '../../scripts/head-motion.mjs';
import { EFFECTS } from '../../src/effects';
import { aim, around, Framing } from '../../src/effects/face';
import {
  CANONICAL,
  fitPose,
  moved,
  onHead,
  PointFilter,
  type Face,
  type Vec3,
} from '../../src/effects/face-pose';
import { prop } from '../../src/effects/props';
import type { Expressions } from '../../src/shared/ml-protocol';
import {
  calibrated,
  CalibrationRun,
  ExpressionWatcher,
  Nudge,
  TYPICAL,
} from '../../src/triggers/expressions';
import { faceResult } from '../face-poses';

const ASPECT = 16 / 9;
const REST: Expressions = { blinkLeft: 0, blinkRight: 0, jaw: 0, brow: 0, smile: 0, pucker: 0, funnel: 0 };
const points = (o: Parameters<typeof faceResult>[0] = {}): Float32Array =>
  faceResult(o).points.map((v, i) => (i % 3 === 1 ? v : v * ASPECT));
const face = (o: Parameters<typeof faceResult>[0] = {}): Face => {
  const p = points(o);
  return { points: p, pose: fitPose(p), expressions: REST, shown: 1 };
};

describe('head pose', () => {
  it.each([
    [0, 0, 0],
    [0.5, 0.1, 0.1],
    [-0.6, -0.3, 0.4],
    [0.2, 0.4, -0.7],
  ])('finds a head turned by %f, %f, %f', (yaw, pitch, roll) => {
    const { pose } = face({ yaw, pitch, roll, x: 0.7, y: 0.45, scale: 0.02 });
    expect(pose.scale).toBeCloseTo(0.02, 4);
    const p = points({ yaw, pitch, roll, x: 0.7, y: 0.45, scale: 0.02 });
    for (const i of [4, 33, 152, 454]) {
      const at = onHead(pose, [...CANONICAL.subarray(i * 3, i * 3 + 3)] as Vec3);
      at.forEach((v, k) => expect(v).toBeCloseTo(p[i * 3 + k]!, 4));
    }
  });
  it('looks at the camera when nothing is turned', () => {
    const { right, up, front } = face().pose;
    expect([right, up, front].map((v) => v.map((n) => Math.round(n) + 0))).toEqual([
      [1, 0, 0],
      [0, -1, 0],
      [0, 0, -1],
    ]);
  });
  it('moves with a resized person', () => {
    const a = face({ x: 0.8, y: 0.4 });
    const b = moved(a, 2, [-0.5, 0.1]);
    const [x, y] = onHead(a.pose, [3, 2, 5]);
    const [u, v] = onHead(b.pose, [3, 2, 5]);
    expect([u, v].map((n, i) => n - ([x, y][i]! * 2 + [-0.5, 0.1][i]!))).toEqual([
      expect.closeTo(0, 5),
      expect.closeTo(0, 5),
    ]);
  });
  it('steadies a trembling face and keeps up with a moving one', () => {
    const f = new PointFilter();
    const xs: number[] = [];
    for (let i = 0; i < 60; i++) {
      const p = points().map((v) => v + (((i * 7919) % 13) / 13 - 0.5) * 0.004);
      xs.push(f.next(p, 0.36, 1 / 30)[12]!);
    }
    const tail = xs.slice(30);
    expect(Math.max(...tail) - Math.min(...tail)).toBeLessThan(0.002);
    // A quick turn of the drawn head: never more than half a centimetre behind.
    const g = new PointFilter();
    let worst = 0;
    for (let i = 0; i < 240; i++) {
      const p = points(headAt(i / 30));
      const out = g.next(p, 0.36, 1 / 30);
      worst = Math.max(worst, Math.abs(out[12]! - p[12]!));
    }
    expect(worst).toBeLessThan(0.0205 / 2);
  });
});

describe('things to wear', () => {
  const worn = EFFECTS.filter((e) => e.category === 'face' && ['hat', 'eyewear'].includes(e.group ?? '')).map(
    (e) => e.id,
  );
  it.each([...worn, 'moustache'])('%s is a sound shape', (id) => {
    const { solid, glass } = prop(id);
    for (const data of glass ? [solid, glass] : [solid]) {
      expect(data.length % 30).toBe(0);
      expect(data.every(Number.isFinite)).toBe(true);
      // Within half a metre of the head, or something went wrong.
      expect(data.every((v) => Math.abs(v) < 50)).toBe(true);
    }
    expect(solid.length / 30).toBeLessThan(9000);
  });
  it('knows which part of the picture they need', () => {
    expect(
      around(
        [
          [0.5, 0.5, 0],
          [0.6, 0.7, 0],
        ],
        1280,
        720,
        0,
      ),
    ).toEqual([360, 360, 72, 144]);
    expect(
      around(
        [
          [-3, 0.5, 0],
          [-2, 0.7, 0],
        ],
        1280,
        720,
        5,
      ),
    ).toBeNull();
  });
});

describe('lasers', () => {
  it('go where the head turns', () => {
    const [left] = aim(face({ yaw: -0.5 }), ASPECT);
    const [right] = aim(face({ yaw: 0.5 }), ASPECT);
    expect(left[0]).toBeLessThan(-0.5);
    expect(right[0]).toBeGreaterThan(0.5);
  });
});

describe('framing', () => {
  const run = (f: Framing, at: [number, number] | null, seconds: number): void => {
    for (let i = 0; i < seconds * 30; i++) f.update(at && { at, height: 0.25 }, 0.4, 1 / 30);
  };
  it('moves to the face, stays inside the picture, and lets go', () => {
    const f = new Framing();
    run(f, [0.6, 0.4], 4);
    expect(f.zoom).toBeCloseTo(1.6, 1);
    expect(f.shown[0]).toBeCloseTo(0.6, 2);
    run(f, [0.02, 0.4], 4);
    expect(f.shown[0]).toBeCloseTo(0.5 / f.zoom, 3);
    run(f, null, 4);
    expect(f.zoom).toBeCloseTo(1, 2);
    expect(f.shown[0]).toBeCloseTo(0.5, 2);
  });
  it('ignores small movements', () => {
    const f = new Framing();
    run(f, [0.5, 0.4], 4);
    const [x] = f.shown;
    run(f, [0.52, 0.41], 2);
    expect(f.shown[0]).toBeCloseTo(x, 4);
  });
});

describe('expressions', () => {
  const watch = (): { log: string[]; feed(e: Partial<Expressions>, from: number, to: number): void } => {
    const log: string[] = [];
    const w = new ExpressionWatcher({ start: (n) => log.push(n), end: (n) => log.push(`-${n}`) });
    return {
      log,
      feed: (e, from, to) => {
        for (let t = from; t < to; t += 33) w.update({ ...REST, ...e }, t);
      },
    };
  };
  const shut = { blinkLeft: 1, blinkRight: 1 };
  it('sees two quick blinks, and not one, a slow pair, a wink or closed eyes', () => {
    const cases: [blinks: [number, number][], both: boolean, seen: boolean][] = [
      [
        [
          [1000, 1130],
          [1400, 1530],
        ],
        true,
        true,
      ],
      [[[1000, 1130]], true, false],
      [
        [
          [1000, 1130],
          [2400, 2530],
        ],
        true,
        false,
      ],
      [
        [
          [1000, 1130],
          [1400, 1530],
        ],
        false,
        false,
      ],
      [
        [
          [1000, 1700],
          [1900, 2700],
        ],
        true,
        false,
      ],
    ];
    for (const [blinks, both, seen] of cases) {
      const w = watch();
      let t = 0;
      for (const [from, to] of blinks) {
        w.feed({}, t, from);
        w.feed(both ? shut : { blinkLeft: 1 }, from, to);
        t = to;
      }
      w.feed({}, t, t + 500);
      expect(w.log.includes('blinks'), JSON.stringify([blinks, both])).toBe(seen);
    }
  });
  it('holds an open mouth, and ignores one that opens while talking', () => {
    const w = watch();
    for (let t = 0; t < 3000; t += 300) {
      w.feed({ jaw: 0.8 }, t, t + 120);
      w.feed({ jaw: 0.1 }, t + 120, t + 300);
    }
    expect(w.log).toEqual([]);
    w.feed({ jaw: 0.9 }, 3000, 4000);
    w.feed({ jaw: 0.1 }, 4000, 4200);
    expect(w.log).toEqual(['mouth', '-mouth']);
  });
  it('learns this face from ten seconds of footage', () => {
    const run = new CalibrationRun(0);
    const said = new Set<string>();
    let t = 0;
    for (; run.step(t); t += 66) {
      const { channel, say } = run.step(t)!;
      said.add(say);
      run.add(
        {
          ...REST,
          blinkLeft: channel === 'blink' ? 0.5 : 0.2,
          blinkRight: channel === 'blink' ? 0.5 : 0.2,
          jaw: channel === 'jaw' ? 0.9 : 0.05,
          brow: channel === 'brow' ? 0.12 : 0.1,
          smile: channel === 'smile' ? 0.6 : 0.1,
        },
        t,
      );
    }
    expect(t / 1000).toBeCloseTo(10, 0);
    expect(said.size).toBe(5);
    const { calibration, missed } = run.result()!;
    expect(calibration.blink).toEqual([0.2, 0.5]);
    expect(calibration.jaw).toEqual([0.05, 0.9]);
    // Eyebrows that did not move keep the typical values.
    expect(missed).toEqual(['brow']);
    expect(calibration.brow).toEqual(TYPICAL.brow);
    expect(calibrated({ ...REST, blinkLeft: 0.35 }, calibration).blinkLeft).toBeCloseTo(0.5);
  });
  it('gives up without a face', () => expect(new CalibrationRun(0).result()).toBeNull());
  it('reminds only after the eyes were closed for long', () => {
    const n = new Nudge();
    const told: number[] = [];
    for (let t = 0; t < 12_000; t += 100) {
      const open = t % 6000 < 1000;
      if (n.update({ ...REST, ...(open ? {} : shut) }, t, 3)) told.push(t);
    }
    expect(told).toEqual([4000, 10_000]);
  });
});
