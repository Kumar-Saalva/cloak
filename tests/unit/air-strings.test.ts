import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { swing } from '../../src/effects/air-strings';
import {
  countOf,
  frequencyOf,
  lengthFor,
  midiOf,
  nameOf,
  noteFor,
  RANGES,
  SCALES,
  tuningOf,
  type ScaleName,
} from '../../src/effects/air-strings/scales';
import { renderPluck } from '../../src/effects/air-strings/sound';
import { AirStrings, MOST_STRINGS, type StringEvent } from '../../src/effects/air-strings/strings';
import type { SeenHand } from '../../src/effects/pen';
import type { Point } from '../../src/shared/ml-protocol';
import { parseCommand } from '../../src/triggers/parser';

const ASPECT = 16 / 9;
const TUNING = tuningOf({});
const SIZE = 0.16;
type Shape = 'point' | 'pinch' | 'fist' | 'open';

/** A hand whose index tip, or pinch, or fist is at `x` (from the middle) and `y`, in heights. */
function hand(shape: Shape, x: number, y: number): SeenHand {
  // Relative to the wrist, upright, in hand sizes. The base of the middle finger is one away.
  const at: [number, number][] = Array.from({ length: 21 }, () => [0, 0]);
  const set = (i: number, px: number, py: number): void => void (at[i] = [px, py]);
  [
    [1, -0.3, -0.2],
    [2, -0.5, -0.45],
    [3, -0.6, -0.65],
    [4, -0.7, -0.85],
  ].forEach(([i, a, b]) => set(i!, a!, b!));
  [5, 9, 13, 17].forEach((base, f) => {
    const fx = -0.3 + f * 0.2;
    const up = shape === 'open' || shape === 'pinch' || (shape === 'point' && f === 0);
    set(base, fx, f === 1 ? -1 : -0.95);
    set(base + 1, fx, up ? -1.35 : -1.25);
    set(base + 2, fx, up ? -1.6 : -1.0);
    set(base + 3, fx, up ? -1.85 : -0.75);
  });
  if (shape === 'pinch') {
    set(6, -0.45, -1.2);
    set(7, -0.6, -1.2);
    set(8, -0.62, -1.4);
    set(4, -0.66, -1.36);
  }
  const anchor: [number, number] = shape === 'fist' ? [0, -0.7] : shape === 'pinch' ? [-0.64, -1.38] : at[8]!;
  const points = at.map(([px, py]): Point => [
    (x + (px - anchor[0]) * SIZE) / ASPECT + 0.5,
    y + (py - anchor[1]) * SIZE,
  ]);
  const world = at.map(([px, py]): [number, number, number] => [px * 0.09, py * 0.09, 0]);
  return { points, world };
}

/** Plays frames at the speed that the model really has. */
class Player {
  t = 10;
  events: StringEvent[] = [];
  constructor(
    readonly air = new AirStrings(),
    readonly step = 1 / 18,
  ) {}
  look(...hands: SeenHand[]): StringEvent[] {
    this.t += this.step;
    const e = this.air.play(hands, ASPECT, this.t, TUNING);
    this.events.push(...e);
    return e;
  }
  /** Moves from one place to another in `n` looks. */
  sweep(shape: Shape, from: [number, number], to: [number, number], n: number, rest: SeenHand[] = []): void {
    for (let i = 0; i <= n; i++)
      this.look(
        hand(shape, from[0] + ((to[0] - from[0]) * i) / n, from[1] + ((to[1] - from[1]) * i) / n),
        ...rest,
      );
  }
  get plucks(): Extract<StringEvent, { type: 'pluck' }>[] {
    return this.events.filter((e) => e.type === 'pluck');
  }
  /** Makes an upright string at `x`. */
  make(x: number, top: number, low: number): void {
    const mid = (top + low) / 2;
    for (let i = 0; i < 5; i++) this.look(hand('pinch', x, mid - 0.03), hand('pinch', x, mid + 0.03));
    for (let i = 1; i <= 12; i++) {
      const k = i / 12;
      this.look(
        hand('pinch', x, mid - 0.03 + (top - mid + 0.03) * k),
        hand('pinch', x, mid + 0.03 + (low - mid - 0.03) * k),
      );
    }
    for (let i = 0; i < 6; i++) this.look(hand('pinch', x, top), hand('pinch', x, low));
    for (let i = 0; i < 4; i++) this.look(hand('open', x, top), hand('open', x, low));
    this.wait();
  }
  wait(n = 18): void {
    for (let i = 0; i < n; i++) this.look();
  }
}
const withHarp = (): Player => {
  const p = new Player();
  p.air.restart(true, TUNING);
  return p;
};

describe('making strings', () => {
  it('pulls one out of the air with two pinching hands, and sounds it once', () => {
    const p = new Player();
    p.make(0.1, 0.2, 0.7);
    expect(p.air.strings).toHaveLength(1);
    const [a, b] = p.air.strings[0]!.ends;
    expect(Math.abs(a.y - b.y)).toBeCloseTo(0.5, 1);
    expect(p.plucks).toHaveLength(1);
    expect(p.events.some((e) => e.type === 'preview')).toBe(true);
    expect(p.air.draft).toBeNull();
  });
  it('gives short strings higher notes', () => {
    const p = new Player();
    p.make(-0.3, 0.1, 0.8);
    p.make(0.3, 0.4, 0.65);
    const [long, short] = p.air.strings;
    expect(short!.note).toBeGreaterThan(long!.note);
  });
  it('makes none from hands that hardly part, from one hand, or from fists', () => {
    const p = new Player();
    p.make(0, 0.47, 0.53);
    p.sweep('pinch', [0, 0.2], [0, 0.8], 15);
    p.wait();
    for (let i = 0; i < 20; i++) p.look(hand('fist', 0, 0.5 - i * 0.015), hand('fist', 0, 0.5 + i * 0.015));
    p.wait();
    expect(p.air.strings).toHaveLength(0);
  });
  it('keeps at most eight and lets the oldest go', () => {
    const p = withHarp();
    const oldest = p.air.strings[0]!.id;
    p.make(0.84, 0.05, 0.95);
    expect(p.air.strings).toHaveLength(MOST_STRINGS);
    expect(p.air.strings.some((s) => s.id === oldest)).toBe(false);
  });
  it('keeps the string if the hands leave the picture', () => {
    const p = new Player();
    for (let i = 0; i <= 14; i++)
      p.look(hand('pinch', 0, 0.47 - i * 0.02), hand('pinch', 0, 0.53 + i * 0.02));
    p.wait();
    expect(p.air.strings).toHaveLength(1);
  });
});

describe('playing', () => {
  it('plays each string of the harp once, in order', () => {
    const p = withHarp();
    p.sweep('point', [0.8, 0.5], [-0.8, 0.5], 10);
    expect(p.plucks.map((e) => e.id)).toEqual(p.air.strings.map((s) => s.id));
    p.events = [];
    p.sweep('point', [-0.8, 0.5], [0.8, 0.5], 10);
    expect(p.plucks.map((e) => e.id)).toEqual(p.air.strings.map((s) => s.id).reverse());
  });
  it('does not miss a string that lies between two looks, and spreads what one look saw', () => {
    const p = withHarp();
    p.sweep('point', [0.75, 0.5], [-0.75, 0.5], 4);
    expect(p.plucks).toHaveLength(8);
    const first = p.air.play([], ASPECT, p.t + 1, TUNING);
    expect(first).toEqual([]);
    const delays = p.plucks.map((e) => e.delay);
    expect(Math.max(...delays)).toBeGreaterThan(0.01);
  });
  it('works on a slow computer too, with eight looks a second', () => {
    const p = new Player(new AirStrings(), 1 / 8);
    p.make(0.5, 0.2, 0.8);
    expect(p.air.strings).toHaveLength(1);
    p.air.restart(true, TUNING);
    p.events = [];
    p.sweep('point', [0.8, 0.5], [-0.8, 0.5], 5);
    expect(p.plucks.map((e) => e.id)).toEqual(p.air.strings.map((s) => s.id));
  });
  it('is louder for a faster finger', () => {
    const [slow, fast] = [30, 5].map((n) => {
      const p = withHarp();
      p.sweep('point', [0.8, 0.5], [-0.8, 0.5], n);
      return p.plucks[3]!.force;
    });
    expect(fast!).toBeGreaterThan(slow! + 0.2);
  });
  it('stays quiet for fists, and a finger that rests on a string', () => {
    const p = withHarp();
    p.sweep('fist', [0.8, 0.5], [-0.8, 0.5], 12);
    p.wait();
    const x = p.air.strings[3]!.ends[0].x;
    for (let i = 0; i < 40; i++) p.look(hand('point', x + 0.004 * Math.sin(i * 2), 0.5));
    expect(p.plucks).toHaveLength(0);
  });
  it('plays with closed fingers too, as if they held a pick, and moves nothing', () => {
    const p = withHarp();
    const before = p.air.strings.map((s) => s.ends);
    p.sweep('pinch', [0.8, 0.5], [-0.8, 0.5], 12);
    expect(new Set(p.plucks.map((e) => e.id)).size).toBe(8);
    p.sweep('pinch', [-0.8, 0.5], [0.8, 0.5], 30);
    expect(p.air.strings.map((s) => s.ends)).toEqual(before);
  });
  it('sounds once when thumb and finger close on a string and let it go', () => {
    const p = withHarp();
    const before = p.air.strings.map((s) => s.ends);
    const { id, ends } = p.air.strings[4]!;
    const x = ends[0].x;
    for (let i = 0; i < 6; i++) p.look(hand('open', x + 0.03, 0.5));
    for (let i = 0; i < 4; i++) p.look(hand('pinch', x + 0.02, 0.5));
    for (let i = 0; i < 6; i++) p.look(hand('open', x + 0.03, 0.5));
    expect(p.plucks.map((e) => e.id)).toEqual([id]);
    expect(p.air.strings.map((s) => s.ends)).toEqual(before);
  });
  it('never moves a string that one hand picks at, wherever and for however long', () => {
    for (const y of [0.35, 0.42, 0.5, 0.58, 0.65]) {
      const p = new Player();
      p.make(0, 0.2, 0.8);
      const before = p.air.strings[0]!.ends;
      for (let i = 0; i < 90; i++)
        p.look(hand(i % 9 < 6 ? 'pinch' : 'open', 0.07 * Math.sin(i / 2), y + 0.02 * Math.sin(i / 5)));
      for (let i = 0; i < 20; i++) p.look(hand('pinch', 0.02, y));
      p.sweep('pinch', [0.02, y], [0.3, y], 8);
      expect(p.air.strings[0]!.ends).toEqual(before);
      expect(p.plucks.length).toBeGreaterThan(8);
    }
  });
  it('does not move an end for a quick pick near it', () => {
    const p = new Player();
    p.make(0, 0.2, 0.8);
    const before = p.air.strings[0]!.ends;
    for (let n = 0; n < 6; n++) {
      for (let i = 0; i < 4; i++) p.look(hand('pinch', -0.04 + i * 0.03, 0.27));
      for (let i = 0; i < 4; i++) p.look(hand('open', 0.05 - i * 0.03, 0.27));
    }
    expect(p.air.strings[0]!.ends).toEqual(before);
  });
  it('stays quiet for a hand that leaves on one side and comes back on the other', () => {
    const p = withHarp();
    p.sweep('point', [0.8, 0.5], [0.78, 0.5], 4);
    p.wait(3);
    p.sweep('point', [-0.8, 0.5], [-0.78, 0.5], 4);
    expect(p.plucks).toHaveLength(0);
  });
  it('plays with both hands at once', () => {
    const p = withHarp();
    for (let i = 0; i <= 8; i++)
      p.look(hand('point', 0.8 - i * 0.09, 0.5), hand('point', -0.8 + i * 0.09, 0.5));
    expect(new Set(p.plucks.map((e) => e.id)).size).toBe(8);
  });
  it('takes no notice of a finger beyond the ends', () => {
    const p = withHarp();
    p.sweep('point', [0.8, 0.98], [-0.8, 0.98], 10);
    expect(p.plucks).toHaveLength(0);
  });
  it('is silenced by a fist', () => {
    const p = withHarp();
    p.sweep('point', [0.8, 0.5], [-0.8, 0.5], 10);
    p.wait();
    const s = p.air.strings[4]!;
    for (let i = 0; i < 10; i++) p.look(hand('fist', s.ends[0].x, 0.5));
    expect(p.events.filter((e) => e.type === 'mute').map((e) => e.id)).toEqual([s.id]);
  });
});

describe('changing strings', () => {
  it('tunes a string by dragging one end, without playing it', () => {
    const p = new Player();
    p.make(0, 0.2, 0.8);
    const before = p.air.strings[0]!;
    const low = before.ends[0].y > before.ends[1].y ? before.ends[0] : before.ends[1];
    p.events = [];
    for (let i = 0; i < 9; i++) p.look(hand('pinch', low.x, low.y));
    p.sweep('pinch', [low.x, low.y], [0, 0.45], 12);
    for (let i = 0; i < 6; i++) p.look(hand('pinch', 0, 0.45));
    for (let i = 0; i < 4; i++) p.look(hand('open', 0, 0.45));
    p.wait();
    expect(p.air.strings).toHaveLength(1);
    expect(p.air.strings[0]!.note).toBeGreaterThan(before.note);
    expect(p.plucks).toHaveLength(0);
  });
  it('throws a string away when its end is dragged out of the picture', () => {
    const p = new Player();
    p.make(0, 0.3, 0.7);
    const top = p.air.strings[0]!.ends.find((e) => e.y < 0.5)!;
    for (let i = 0; i < 9; i++) p.look(hand('pinch', top.x, top.y));
    p.sweep('pinch', [top.x, top.y], [0, 0.03], 8);
    for (let i = 0; i < 4; i++) p.look(hand('pinch', 0, 0.01));
    p.wait();
    expect(p.air.strings).toHaveLength(0);
  });
  it('is taken from near an end, without a jump', () => {
    const p = new Player();
    p.make(0, 0.2, 0.8);
    const before = p.air.strings[0]!;
    const top = before.ends.find((e) => e.y < 0.5)!;
    for (let i = 0; i < 9; i++) p.look(hand('pinch', top.x + 0.08, top.y - 0.06));
    expect(p.air.strings[0]!.ends.find((e) => e.y < 0.5)!.y).toBeCloseTo(top.y, 2);
    p.sweep('pinch', [top.x + 0.08, top.y - 0.06], [top.x + 0.08, 0.5], 10);
    expect(p.air.strings[0]!.note).toBeGreaterThan(before.note);
  });
  it('moves as a whole when each hand has one end, and keeps its note', () => {
    const p = new Player();
    p.make(0, 0.2, 0.8);
    const before = p.air.strings[0]!;
    const both = (shape: Shape, x: number): void => void p.look(hand(shape, x, 0.2), hand(shape, x, 0.8));
    for (let i = 0; i < 9; i++) both('pinch', 0);
    for (let i = 0; i <= 12; i++) both('pinch', (0.4 * i) / 12);
    for (let i = 0; i < 6; i++) both('pinch', 0.4);
    for (let i = 0; i < 4; i++) both('open', 0.4);
    const [after] = p.air.strings;
    expect(p.air.strings).toHaveLength(1);
    expect(after!.note).toBe(before.note);
    for (const i of [0, 1] as const) expect(after!.ends[i].x - before.ends[i].x).toBeCloseTo(0.4, 1);
  });
  it('is deleted by a fist that stays on it, only that one, and comes back with undo', () => {
    const p = withHarp();
    const { id, ends } = p.air.strings[4]!;
    for (let i = 0; i < 15; i++) p.look(hand('fist', ends[0].x, 0.5));
    expect(p.air.strings).toHaveLength(8);
    expect(p.air.fading.get(id)).toBeGreaterThan(0.2);
    for (let i = 0; i < 15; i++) p.look(hand('fist', ends[0].x, 0.5));
    expect(p.air.strings.map((s) => s.id)).not.toContain(id);
    expect(p.air.strings).toHaveLength(7);
    p.air.undo();
    expect(p.air.strings.map((s) => s.id)).toContain(id);
    // Passing over them all deletes none.
    p.sweep('fist', [0.8, 0.5], [-0.8, 0.5], 40);
    expect(p.air.strings).toHaveLength(8);
  });
  it('takes back the last string and a clearing', () => {
    const p = withHarp();
    expect(p.air.undo()).toBe(true);
    expect(p.air.strings).toHaveLength(7);
    p.air.clear();
    expect(p.air.strings).toHaveLength(0);
    expect(p.air.undo()).toBe(true);
    expect(p.air.strings).toHaveLength(7);
    expect(new AirStrings().undo()).toBe(false);
  });
});

/** What the model saw in 200 photos of real hands (HaGRID). Not shared, so elsewhere these are skipped. */
const REAL = 'tests/fixtures/real-hands.json';
describe.skipIf(!existsSync(REAL))('with real hands', () => {
  type Sign = 'ok' | 'one' | 'palm' | 'fist';
  const real = existsSync(REAL)
    ? (JSON.parse(readFileSync(REAL, 'utf8')) as Record<Sign, [number, number][][]>)
    : { ok: [], one: [], palm: [], fist: [] };
  /** That hand, as large as somebody's at a desk, with the middle of its thumb and index tips at `x`, `y`. */
  const put = (h: [number, number][], x: number, y: number, by: 'pinch' | 'tip' = 'pinch'): SeenHand => {
    const size = Math.hypot(h[9]![0] - h[0]![0], h[9]![1] - h[0]![1]);
    const k = SIZE / size;
    const [cx, cy] = by === 'tip' ? h[8]! : [(h[4]![0] + h[8]![0]) / 2, (h[4]![1] + h[8]![1]) / 2];
    // The model is never quite still.
    const shake = (): number => (Math.random() - 0.5) * 0.004;
    return {
      points: h.map(([px, py]): Point => [
        ((px - cx) * k + x + shake()) / ASPECT + 0.5,
        (py - cy) * k + y + shake(),
      ]),
      world: [],
    };
  };
  const pull = (
    p: Player,
    a: [number, number][],
    b: [number, number][],
    open: [number, number][],
    far: number,
  ): void => {
    for (let i = 0; i <= 14; i++) {
      const x = 0.15 + ((far / 2 - 0.15) * Math.min(12, i)) / 12;
      p.look(put(a, -x, 0.5), put(b, x, 0.5));
    }
    for (let i = 0; i < 4; i++) p.look(put(open, -far / 2, 0.5), put(open, far / 2, 0.5));
    p.wait();
  };

  it('nine of ten pairs of pinching hands make a string, with different notes for different lengths', () => {
    let made = 0;
    const notes = new Set<number>();
    real.ok.forEach((a, i) => {
      const p = new Player();
      const far = [0.45, 0.7, 1, 1.3][i % 4]!;
      pull(p, a, real.ok[(i + 7) % real.ok.length]!, real.palm[i % real.palm.length]!, far);
      if (p.air.strings.length !== 1) return;
      made++;
      notes.add(p.air.strings[0]!.note);
    });
    console.log(`${made} of ${real.ok.length} pairs, notes ${[...notes].sort((x, y) => x - y).join(' ')}`);
    expect(made / real.ok.length).toBeGreaterThan(0.8);
    expect(notes.size).toBeGreaterThanOrEqual(4);
  });
  it('nine of ten fists delete a string, and open or pointing hands hardly ever', () => {
    const deleted = { fist: 0, palm: 0, one: 0 };
    for (const sign of ['fist', 'palm', 'one'] as const)
      for (const h of real[sign]) {
        const p = withHarp();
        // The palm lies on the string.
        const [x, y] = [(h[0]![0] + h[5]![0] + h[17]![0]) / 3, (h[0]![1] + h[5]![1] + h[17]![1]) / 3];
        const mid = h.map((q, i): [number, number] => (i === 8 ? [x, y] : q));
        const s = p.air.strings[4]!;
        for (let i = 0; i < 34; i++) {
          const seen = put(mid, s.ends[0].x, 0.5, 'tip');

          const k = SIZE / Math.hypot(h[9]![0] - h[0]![0], h[9]![1] - h[0]![1]);
          seen.points[8] = [((h[8]![0] - x) * k + s.ends[0].x) / ASPECT + 0.5, (h[8]![1] - y) * k + 0.5];
          p.look(seen);
        }
        if (p.air.strings.length < 8) deleted[sign]++;
      }
    console.log('deleted', deleted, 'of', real.fist.length, real.palm.length, real.one.length);
    expect(deleted.fist / real.fist.length).toBeGreaterThan(0.8);
    // One photo of a pointing hand is seen as a fist. Undo brings the string back.
    expect(deleted.palm + deleted.one).toBeLessThanOrEqual(1);
  });
  it('a hand that picks at a string with thumb and finger plays it and never moves it', () => {
    let [moved, played] = [0, 0];
    real.ok.forEach((h, n) => {
      const p = withHarp();
      const before = JSON.stringify(p.air.strings.map((s) => s.ends));
      const { x } = p.air.strings[4]!.ends[0];
      const open = real.palm[n % real.palm.length]!;
      for (let i = 0; i < 80; i++)
        p.look(put(i % 10 < 6 ? h : open, x + 0.05 * Math.sin((i * Math.PI) / 5), 0.5));
      if (JSON.stringify(p.air.strings.map((s) => s.ends)) !== before) moved++;
      if (p.plucks.length >= 8) played++;
    });
    console.log(`moved by ${moved}, played by ${played} of ${real.ok.length}`);
    expect(moved).toBe(0);
    expect(played / real.ok.length).toBeGreaterThan(0.9);
  });
  it('a pinch that stays at an end takes hold of it', () => {
    let took = 0;
    for (const h of real.ok) {
      const p = new Player();
      p.make(0, 0.2, 0.8);
      const { note } = p.air.strings[0]!;
      for (let i = 0; i < 9; i++) p.look(put(h, 0.03, 0.22));
      for (let i = 0; i <= 10; i++) p.look(put(h, 0.03, 0.22 + i * 0.025));
      if (p.air.strings[0]!.note > note) took++;
    }
    console.log(`${took} of ${real.ok.length} took the end`);
    expect(took / real.ok.length).toBeGreaterThan(0.85);
  });
  it('open hands and fists make none', () => {
    let made = 0;
    for (const sign of ['palm', 'fist', 'one'] as const)
      real[sign].forEach((h, i) => {
        const p = new Player();
        pull(p, h, real[sign][(i + 5) % real[sign].length]!, real.palm[0]!, 0.8);
        made += p.air.strings.length;
      });
    console.log(`${made} by mistake`);
    expect(made).toBeLessThanOrEqual(2);
  });
  it('misses few when the hand gets lost in every fourth look', () => {
    let played = 0;
    for (const h of real.one) {
      const p = withHarp();
      for (let i = 0; i <= 16; i++) p.look(...(i % 4 === 3 ? [] : [put(h, 0.8 - i * 0.1, 0.5, 'tip')]));
      played += new Set(p.plucks.map((e) => e.id)).size;
    }
    console.log(`${played} of ${real.one.length * 8} plucks`);
    expect(played / real.one.length / 8).toBeGreaterThan(0.9);
  });
  it.each([0.45, 1.1])('a pointing finger plays all strings, passing in %f s', (seconds) => {
    let played = 0;
    for (const h of real.one) {
      const p = withHarp();
      const n = Math.round(seconds * 18);
      for (let i = 0; i <= n; i++) p.look(put(h, 0.8 - (1.6 * i) / n, 0.5, 'tip'));
      expect(p.plucks.length).toBeLessThanOrEqual(10);
      played += new Set(p.plucks.map((e) => e.id)).size;
    }
    console.log(`${played} of ${real.one.length * 8} plucks`);
    expect(played / real.one.length / 8).toBeGreaterThan(0.93);
  });
});

describe('notes', () => {
  it('gives strings pulled sideways, up to as far as arms reach, different notes', () => {
    const n = countOf(TUNING);
    const all = [0.3, 0.5, 0.7, 0.9, 1.1, 1.3].map((l) => noteFor(l, n, null));
    expect(new Set(all).size).toBe(6);
  });
  it('follows the scale from 131 Hz up', () => {
    expect([0, 1, 2, 3, 4, 5].map((i) => nameOf(i, TUNING, false))).toEqual([
      'C3',
      'D3',
      'E♭3',
      'G3',
      'A♭3',
      'C4',
    ]);
    expect(frequencyOf(midiOf(0, TUNING))).toBeCloseTo(130.81, 1);
    const malkauns = tuningOf({ scale: 'malkauns', key: '2' });
    expect([0, 1, 2, 3, 4].map((i) => nameOf(i, malkauns, true))).toEqual(['Sa', 'ga', 'ma', 'dha', 'ni']);
  });
  it('uses the whole range, does not flicker, and survives odd settings', () => {
    const n = countOf(TUNING);
    expect(noteFor(2, n, null)).toBe(0);
    expect(noteFor(0, n, null)).toBe(n - 1);
    for (let i = 0; i < n; i++) expect(noteFor(lengthFor(i, n), n, null)).toBe(i);
    const between = (lengthFor(4, n) + lengthFor(5, n)) / 2;
    for (const d of [-0.004, 0.004]) expect(noteFor(between + d, n, 4)).toBe(4);
    expect(tuningOf({ scale: 'constructor', key: 'x', range: 'nope' })).toEqual(TUNING);
  });
});

/** The strongest frequency near `f`, from the turning of its phase between two long windows. */
function pitch(x: Float32Array, rate: number, f: number): number {
  const n = Math.round(rate * 0.25);
  const phase = (from: number): number => {
    let [re, im] = [0, 0];
    for (let i = 0; i < n; i++) {
      const v = (x[from + i] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
      const a = (2 * Math.PI * f * (from + i)) / rate;
      re += v * Math.cos(a);
      im -= v * Math.sin(a);
    }
    return Math.atan2(im, re);
  };
  const hop = Math.round(rate * 0.05);
  let turn = phase(3000 + hop) - phase(3000);
  turn -= 2 * Math.PI * Math.round(turn / (2 * Math.PI));
  return f + (turn * rate) / (2 * Math.PI * hop);
}

describe('the sound of a string', () => {
  it.each([44100, 48000])('is in tune at %i Hz for every note', (rate) => {
    const midis = new Set<number>();
    for (const scale of Object.keys(SCALES) as ScaleName[])
      for (const range of Object.keys(RANGES))
        for (const key of ['0', '11']) {
          const t = tuningOf({ scale, range, key });
          for (let i = 0; i < countOf(t); i++) midis.add(midiOf(i, t));
        }
    for (const midi of midis) {
      const f = frequencyOf(midi);
      const x = renderPluck({ frequency: f, force: 0.6, where: 0.3, seconds: 0.45 }, rate);
      expect(Math.abs(1200 * Math.log2(pitch(x, rate, f) / f)), `note ${midi}`).toBeLessThan(3);
    }
  });
  it('begins and ends in silence, never clips, dies away, and is louder when plucked harder', () => {
    for (const frequency of [65, 131, 440, 1661]) {
      const [soft, hard] = [0.1, 1].map((force) => renderPluck({ frequency, force, where: 0.4 }, 48000));
      const top = (x: Float32Array): number => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
      expect(Math.abs(hard![0]!)).toBe(0);
      expect(Math.abs(hard!.at(-1)!)).toBeLessThan(1e-4);
      expect(top(hard!)).toBeLessThanOrEqual(1);
      expect(hard!.every(Number.isFinite)).toBe(true);
      expect(top(hard!)).toBeGreaterThan(top(soft!) * 2);
      expect(top(hard!.slice(hard!.length * 0.8))).toBeLessThan(top(hard!) * 0.25);
    }
  });
  it('still rings after half a second, for high notes too', () => {
    for (const frequency of [131, 440, 1661]) {
      const x = renderPluck({ frequency, force: 0.7, where: 0.4 }, 48000);
      const loud = (from: number): number =>
        Math.sqrt(x.slice(from, from + 4800).reduce((s, v) => s + v * v, 0) / 4800);
      expect(loud(24000), `${frequency}`).toBeGreaterThan(loud(2400) * 0.03);
    }
  });
});

describe('around it', () => {
  it('swings and comes to rest', () => {
    const hit = { at: 0, force: 1, where: 0.5 };
    expect(Math.abs(swing(hit, 0.6, 0)[0])).toBeGreaterThan(0.01);
    expect(Math.abs(swing(hit, 0.6, 3.9)[0])).toBeLessThan(0.001);
    expect(swing(null, 0.6, 0)).toEqual([0, 0]);
  });
  it.each([
    ['cloak air strings', 'on:strings'],
    ['hey cloak strings', 'on:strings'],
    ['cloak strings off', 'off:strings'],
    ['cloak air strings return', 'off:strings'],
    ['cloak clear strings', 'erase'],
    ['cloak hearts', 'on:hearts'],
    ['cloak pen', 'on:draw'],
  ])('understands "%s"', (said, intent) => {
    expect(parseCommand(said, true)).toBe(intent);
  });
});
