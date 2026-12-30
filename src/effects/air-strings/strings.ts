import type { Point } from '../../shared/ml-protocol';
import { distance, handSize, isFist, middle, OneEuro, stretched } from '../hands';
import type { SeenHand, Spot } from '../pen';
import { countOf, lengthFor, noteFor, SHORTEST, type Tuning } from './scales';

/** One string. It stays where it was made: `x` counts from the middle, both in heights of the picture. */
export interface AirString {
  id: number;
  ends: [Spot, Spot];
  note: number;
  /** The last pluck: when (seconds), how hard, and where on the string, 0..1. */
  hit: { at: number; force: number; where: number } | null;
}
/** A string being made. */
export interface Draft {
  ends: [Spot, Spot];
  note: number;
  /** Long enough to stay. */
  ready: boolean;
}
export type StringEvent =
  | { type: 'pluck'; id: number; note: number; force: number; where: number; delay: number }
  /** Quiet, for the user only: the note of a string that is being stretched. */
  | { type: 'preview'; note: number }
  | { type: 'mute'; id: number };

export const MOST_STRINGS = 8;

/**
 * Gap between the tips of thumb and index finger, in hand sizes: closed below the first, open above the second.
 * Of 100 photos of real pinches 95 are below 0.27, and open hands are above 0.6. The model's own depth is no help:
 * with it, only a third of those pinches counted.
 */
const CLOSED = 0.36;
const OPENED = 0.55;
/** In a fist the two tips are near each other as well, but then the index tip is this near its own knuckle. */
const ROLLED = 0.25;
/** A pinch must be held for this long by a hand that is not rushing. Quick fingers touch by accident. */
const HOLD_S = 0.09;
/** Hand sizes per second. */
const STEADY = 5;
/** Open for this long: a single wrong look must not let go. */
const RELEASE_S = 0.05;
/** How near an end a pinch takes hold of it, in heights of the picture. */
const NEAR = 0.13;
/** But not further along the string than this part of it: between its ends a string is only for playing. */
const NEAR_PART = 0.3;
/**
 * It takes hold of an end when it began there and stays within REST of one place for this long. A hand that plays
 * closes its fingers as well, only not for long and not in one place.
 */
const TAKE_S = 0.3;
const REST = 0.035;
/** Fingers that close this near a string and open again have picked it, unless they stayed closed for longer. */
const PICK = 0.05;
const PICK_S = 0.8;
/** They also pass through it then, which is the same pluck. */
const PICKED_S = 0.3;
/** An end that is let go this near the edge of the picture is thrown away with its string. */
const EDGE = 0.05;
/** A hand that is not seen for longer has gone. */
const LOST_S = 0.35;
/** The same for one that is pinching, since a string is lost with it. */
const LOST_PINCHING_S = 0.8;
/** Further than this from one look to the next, it is another hand: heights of the picture, and those per second. */
const JUMP = 0.3;
const FASTEST = 3;
/** Two looks further apart than this say nothing about what lies between them. */
const GAP_S = 0.35;
/** A finger within this distance of a string is on neither side of it. */
const BAND = 0.007;
/** The ends of a string are for taking hold of it. */
const TIPS = 0.03;
/** Hand sizes per second: slower is not a pluck, and from the second on it is as loud as it gets. */
const SLOWEST = 0.3;
const HARDEST = 9;
/** A hand that has just let go of something does not play at once. */
const QUIET_S = 0.35;
/** The same string does not sound again sooner. */
const AGAIN_S = 0.06;
/** Strings that are swept over sound one after the other, even if one look sees it all. */
const SPREAD_S = 0.012;
/** A fist on a string for this long silences it. */
const FIST_S = 0.3;
const FIST_NEAR = 0.1;
/** After this long it removes the string. */
const REMOVE_S = 1.2;
const HISTORY = 20;
/** The index tip plays while it is this far from its knuckle, in hand sizes. A flick bends the finger. */
const REACHES = 0.45;
/** The tips that play: index and middle finger, and which of `stretched` each one is. */
const PLAYS = [
  { tip: 8, finger: 0 },
  { tip: 12, finger: 1 },
] as const;

interface Tip extends Spot {
  t: number;
  side: 1 | -1;
}
interface Held {
  id: number;
  /** Which end. A whole string moves when two hands have one each. */
  part: 0 | 1;
  /** From the pinch to that end, so that nothing jumps when it is taken. */
  off: Spot;
}
interface Tracked {
  at: Spot;
  /** The size of the hand, followed slowly. */
  size: number;
  t: number;
  speed: number;
  tips: (Spot | null)[];
  /** For each string and finger: where the finger was when it was last clearly on one side. */
  sides: Map<string, Tip>;
  pinch: {
    since: number;
    /** It counts. */
    sure: boolean;
    spot: Spot;
    /** Where it began. */
    from: Spot;
    /** Where it rests, and since when. */
    rest: Spot;
    restSince: number;
    smooth: [OneEuro, OneEuro];
    held: Held | null;
    /** Since when it looks open. */
    openSince: number | null;
    /** What it was for is over: it must open first. */
    done: boolean;
  } | null;
  quietUntil: number;
  fistSince: number | null;
  /** The string that the fist is on. */
  fistOn: number | null;
}

const apart = (a: Spot, b: Spot): number => Math.hypot(a.x - b.x, a.y - b.y);
const minus = (a: Spot, b: Spot): Spot => ({ x: a.x - b.x, y: a.y - b.y });
const plus = (a: Spot, b: Spot): Spot => ({ x: a.x + b.x, y: a.y + b.y });
const mix = (a: Spot, b: Spot, k: number): Spot => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k });

/** Where `p` is on the line through the string: 0..1 along it, and how far to its side. */
function against([a, b]: [Spot, Spot], p: Spot): { along: number; off: number } {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const length = Math.max(1e-6, Math.hypot(dx, dy));
  const [px, py] = [p.x - a.x, p.y - a.y];
  return { along: (px * dx + py * dy) / length / length, off: (dx * py - dy * px) / length };
}

/**
 * The instrument, apart from any camera, picture or sound. Two pinching hands pull a string out of the air; a
 * finger that passes through one plucks it; a pinch at an end moves that end.
 */
export class AirStrings {
  strings: readonly AirString[] = [];
  draft: Draft | null = null;
  /** Every hand that is seen, for the rings that show it. `closed` 0..1: how near it is to a pinch. */
  marks: { at: Spot; closed: number; sure: boolean }[] = [];
  private hands: Tracked[] = [];
  private making: [Tracked, Tracked] | null = null;
  private at = -Infinity;
  private events: StringEvent[] = [];
  private nextId = 1;
  /** What undo takes back: a string that was made, or some that were removed. */
  private history: { made: number | null; gone: readonly AirString[] }[] = [];
  /** Strings that a fist is about to remove, 0..1. */
  readonly fading = new Map<number, number>();

  /** The hands as the model saw them in the frame of time `t`, in seconds. */
  play(seen: SeenHand[], aspect: number, t: number, tuning: Tuning): StringEvent[] {
    if (t <= this.at) return [];
    this.at = t;
    const events: StringEvent[] = (this.events = []);
    const count = countOf(tuning);
    const present = this.follow(seen, aspect, t).map((h) => ({ ...h, ...thumbToIndex(h.points, aspect) }));
    for (const p of present) this.pinching(p.hand, p, aspect, t);
    this.make(count, t);
    this.carry(count);
    this.fading.clear();
    for (const { hand, points } of present) this.silence(hand, points, aspect, t);
    this.pluck(present, t);
    this.marks = present.map(({ hand, gap, spot }) => ({
      at: hand.pinch?.spot ?? this.target(spot),
      closed: Math.min(1, Math.max(0, (1 - gap) / (1 - CLOSED))),
      // At an end it turns bright once it holds it.
      sure: hand.pinch?.sure === true && !hand.pinch.done && !this.wanted(hand.pinch),
    }));
    return events;
  }

  // --- By hand and by command ------------------------------------------------------------------

  /** Takes back the last string that was made, or brings back what was removed last. */
  undo(): boolean {
    const last = this.history.pop();
    if (!last) {
      if (!this.strings.length) return false;
      // Of the harp that was there from the beginning.
      this.strings = this.strings.slice(0, -1);
      return true;
    }
    this.strings = [...last.gone, ...this.strings.filter((s) => s.id !== last.made)].slice(-MOST_STRINGS);
    return true;
  }
  clear(): void {
    this.remember(null, this.strings);
    this.strings = [];
    this.drop();
  }
  private remember(made: number | null, gone: readonly AirString[]): void {
    if (made !== null || gone.length) this.history = [...this.history, { made, gone }].slice(-HISTORY);
  }
  private remove(id: number): void {
    this.remember(
      null,
      this.strings.filter((s) => s.id === id),
    );
    this.strings = this.strings.filter((s) => s.id !== id);
  }
  /** Starts anew: with nothing, or with a harp that is ready to play. */
  restart(harp: boolean, tuning: Tuning): void {
    this.strings = harp ? this.harp(tuning) : [];
    this.history = [];
    this.fading.clear();
    this.hands = [];
    this.at = -Infinity;
    this.drop();
  }
  /** Another scale or key: each string takes the note that its length has there. */
  retune(tuning: Tuning): void {
    const count = countOf(tuning);
    this.strings = this.strings.map((s) => ({ ...s, note: noteFor(apart(...s.ends), count, null) }));
  }

  private drop(): void {
    this.making = this.draft = null;
    this.marks = [];
    for (const { pinch } of this.hands) if (pinch) Object.assign(pinch, { held: null, done: true });
  }

  /** Eight strings side by side, low on the left as the user sees it, in the middle of the notes. */
  private harp(tuning: Tuning): AirString[] {
    const count = countOf(tuning);
    const first = Math.max(0, Math.round(count * 0.55 - MOST_STRINGS / 2));
    return Array.from({ length: MOST_STRINGS }, (_, i) => {
      const note = Math.min(count - 1, first + i);
      const half = lengthFor(note, count) / 2;
      // The user sees themselves in a mirror.
      const x = 0.66 - (i * 1.32) / (MOST_STRINGS - 1);
      return this.string([{ x, y: 0.5 - half }, { x, y: 0.5 + half }], note); // prettier-ignore
    });
  }
  private string(ends: [Spot, Spot], note: number): AirString {
    return { id: this.nextId++, ends, note, hit: null };
  }

  // --- Which hand is which ---------------------------------------------------------------------

  /** By place, since the model mixes up left and right. */
  private follow(
    seen: SeenHand[],
    aspect: number,
    t: number,
  ): { hand: Tracked; points: Point[]; before: Tracked['tips'] | null }[] {
    this.hands = this.hands.filter((h) => {
      if (t - h.t <= (h.pinch?.sure ? LOST_PINCHING_S : LOST_S)) return true;
      this.lost(h, aspect);
      return false;
    });
    const spots = seen.map(({ points }) => {
      const [x, y] = middle([points[0], points[5], points[17]].filter((p): p is Point => p !== undefined));
      return { x: (x - 0.5) * aspect, y };
    });
    const pairs = spots
      .flatMap((s, i) => this.hands.map((hand) => ({ i, hand, d: apart(s, hand.at) })))
      .filter(({ d, hand }) => d < JUMP + FASTEST * (t - hand.t))
      .sort((a, b) => a.d - b.d);
    const known = new Map<number, Tracked>();
    const taken = new Set<Tracked>();
    for (const { i, hand } of pairs)
      if (!known.has(i) && !taken.has(hand)) {
        known.set(i, hand);
        taken.add(hand);
      }
    return seen.map(({ points }, i) => {
      const at = spots[i] ?? { x: 0, y: 0 };
      const size = Math.max(0.02, handSize(points, aspect));
      const straight = stretched(points, aspect);
      const tips = PLAYS.map(({ tip, finger }) => {
        const p = points[tip];
        const plays = straight[finger] || (finger === 0 && distance(p, points[5], aspect) > REACHES * size);
        return p && plays ? { x: (p[0] - 0.5) * aspect, y: p[1] } : null;
      });
      const same = known.get(i);
      if (!same) {
        const hand: Tracked = {
          at, size, t, tips, speed: 0, sides: new Map(), pinch: null, quietUntil: 0, fistSince: null, fistOn: null,
        }; // prettier-ignore
        this.hands.push(hand);
        return { hand, points, before: null };
      }
      const before = t - same.t <= GAP_S ? same.tips : null;
      if (!before) same.sides.clear();
      // Hands come and go in size as they turn, so this follows slowly.
      same.size += (size - same.size) * 0.3;
      same.speed = apart(at, same.at) / Math.max(1e-3, t - same.t) / same.size;
      Object.assign(same, { at, t, tips });
      return { hand: same, points, before };
    });
  }

  /** A hand has gone. What it was making stays, and an end that it took out of the picture is thrown away. */
  private lost(hand: Tracked, aspect: number): void {
    if (this.making?.includes(hand)) this.finish(this.at);
    const held = hand.pinch?.held;
    if (held && hand.pinch) this.letGo(held, hand.pinch.spot, aspect, EDGE * 3);
  }

  // --- Pinching --------------------------------------------------------------------------------

  private pinching(
    hand: Tracked,
    { gap, spot, rolled, before }: Fingers & { before: Tracked['tips'] | null },
    aspect: number,
    t: number,
  ): void {
    const { pinch } = hand;
    if (!pinch) {
      if (gap > CLOSED || rolled) return;
      const smooth: [OneEuro, OneEuro] = [new OneEuro(2, 8), new OneEuro(2, 8)];
      smooth.forEach((f, i) => f.next(i ? spot.y : spot.x, 0));
      hand.pinch = {
        since: t,
        sure: false,
        spot,
        from: spot,
        rest: spot,
        restSince: t,
        smooth,
        held: null,
        openSince: null,
        done: false,
      };
      return;
    }
    if (gap > OPENED) {
      pinch.openSince ??= t;
      if (pinch.sure && t - pinch.openSince < RELEASE_S) return;
      hand.pinch = null;
      if (pinch.held) {
        hand.sides.clear();
        hand.quietUntil = t + QUIET_S;
        this.letGo(pinch.held, pinch.spot, aspect, EDGE);
      } else if (this.making?.includes(hand)) this.finish(t);
      else if (!pinch.done && t - pinch.since < PICK_S) this.pick(hand, pinch.spot, t);
      return;
    }
    pinch.openSince = null;
    // While the fingers part, the place between them moves: the string stays where they were closed.
    if (gap < (CLOSED + OPENED) / 2) {
      const dt = before ? 1 / 20 : 0.2;
      pinch.spot = { x: pinch.smooth[0].next(spot.x, dt), y: pinch.smooth[1].next(spot.y, dt) };
    }
    if (apart(pinch.spot, pinch.rest) > REST) Object.assign(pinch, { rest: pinch.spot, restSince: t });
    if (!pinch.sure) {
      if (hand.speed > STEADY) pinch.since = t;
      else if (t - pinch.since >= HOLD_S) pinch.sure = true;
    }
    if (pinch.sure && t - pinch.restSince >= TAKE_S && !this.making?.includes(hand))
      pinch.held ??= this.wanted(pinch);
  }

  /** The end that a pinch is about to take hold of: the one where it began and still is. */
  private wanted({ from, spot, done }: NonNullable<Tracked['pinch']>): Held | null {
    const end = done ? null : this.endNear(spot);
    const first = end && this.endNear(from);
    return first && first.id === end.id && first.part === end.part ? end : null;
  }

  /** The end of a string that a pinch at `p` can take hold of. */
  private endNear(p: Spot): Held | null {
    const taken = this.hands.flatMap((h) => h.pinch?.held ?? []);
    let best: Held | null = null;
    let least = 1;
    for (const { id, ends } of this.strings) {
      const { along } = against(ends, p);
      for (const part of [0, 1] as const) {
        const d = apart(ends[part], p) / NEAR;
        if (d >= least || (part ? 1 - along : along) > NEAR_PART) continue;
        if (taken.some((h) => h.id === id && h.part === part)) continue;
        [best, least] = [{ id, part, off: minus(ends[part], p) }, d];
      }
    }
    return best;
  }
  /** Where the ring of a hand goes: onto the end that it would take hold of. */
  private target(p: Spot): Spot {
    const held = this.endNear(p);
    return held ? plus(p, held.off) : p;
  }

  // --- Making strings and moving their ends ----------------------------------------------------

  private make(count: number, t: number): void {
    if (!this.making) {
      // Both must be in view now: one that has just gone is only remembered.
      const free = this.hands.filter(
        // One that rests at an end wants that end.
        ({ t: at, pinch: p }) => at === t && p?.sure && !p.held && !p.done && !this.wanted(p),
      );
      const [a, b] = free;
      if (!a || !b) return;
      this.making = [a, b];
    }
    const [a, b] = this.making.map((h) => h.pinch?.spot) as [Spot | undefined, Spot | undefined];
    if (!a || !b) return void this.finish(t);
    const length = apart(a, b);
    const before = this.draft?.note ?? null;
    const note = noteFor(length, count, before);
    const ready = length >= SHORTEST;
    if (ready && note !== before) this.events.push({ type: 'preview', note });
    this.draft = { ends: [a, b], note: ready ? note : (before ?? note), ready };
  }

  /** Keeps the string that is being made, if it is long enough, and sounds it once. */
  private finish(t: number): void {
    const { making, draft } = this;
    this.making = this.draft = null;
    for (const h of making ?? []) {
      if (h.pinch) h.pinch.done = true;
      h.quietUntil = t + QUIET_S;
      h.sides.clear();
    }
    if (!draft?.ready) return;
    const made = this.string(draft.ends, draft.note);
    const all = [...this.strings, made];
    this.remember(made.id, all.slice(0, -MOST_STRINGS));
    this.strings = all.slice(-MOST_STRINGS);
    this.sound(made, 0.55, 0.3, 0, t);
  }

  private carry(count: number): void {
    for (const { pinch } of this.hands) {
      const held = pinch?.held;
      const s = held && this.strings.find((x) => x.id === held.id);
      if (!pinch || !held) continue;
      if (!s) {
        Object.assign(pinch, { held: null, done: true });
        continue;
      }
      const to = plus(pinch.spot, held.off);
      const ends: [Spot, Spot] = [...s.ends];
      ends[held.part] = to;
      if (apart(...ends) < SHORTEST / 2) continue;
      const note = noteFor(apart(...ends), count, s.note);
      if (note !== s.note) this.events.push({ type: 'preview', note });
      this.change({ ...s, ends, note });
    }
  }

  private change(s: AirString): void {
    this.strings = this.strings.map((x) => (x.id === s.id ? s : x));
    for (const h of this.hands) for (const { tip } of PLAYS) h.sides.delete(`${s.id} ${tip}`);
  }

  private letGo({ id }: Held, at: Spot, aspect: number, edge: number): void {
    const s = this.strings.find((x) => x.id === id);
    if (!s) return;
    const out = Math.abs(at.x) > aspect / 2 - edge || at.y < edge || at.y > 1 - edge;
    if (out || apart(...s.ends) < SHORTEST) this.remove(id);
  }

  // --- Playing ---------------------------------------------------------------------------------

  private sound(s: AirString, force: number, where: number, delay: number, t: number): void {
    this.strings = this.strings.map((x) => (x.id === s.id ? { ...x, hit: { at: t, force, where } } : x));
    this.events.push({ type: 'pluck', id: s.id, note: s.note, force, where, delay });
  }

  /** Thumb and finger have closed on a string and let it go. */
  private pick(hand: Tracked, at: Spot, t: number): void {
    let on: { s: AirString; along: number } | null = null;
    let least = PICK;
    for (const s of this.strings) {
      const { along, off } = against(s.ends, at);
      if (along > TIPS && along < 1 - TIPS && Math.abs(off) < least)
        [on, least] = [{ s, along }, Math.abs(off)];
    }
    if (!on) return;
    // The fingers spring apart, over the string: that is not another pluck.
    hand.quietUntil = t + PICKED_S / 2;
    if (!on.s.hit || t - on.s.hit.at > PICKED_S) this.sound(on.s, 0.5, on.along, 0, t);
  }

  /** A fist silences the string that it is on, and removes it if it stays. */
  private silence(hand: Tracked, points: Point[], aspect: number, t: number): void {
    if (hand.pinch || !isFist(points, aspect)) return void (hand.fistSince = null);
    let on: AirString | null = null;
    let least = FIST_NEAR;
    for (const s of this.strings) {
      const { along, off } = against(s.ends, hand.at);
      if (along >= 0 && along <= 1 && Math.abs(off) < least) [on, least] = [s, Math.abs(off)];
    }
    // For each string anew, so that a fist which moves on does not sweep them all away.
    if (!on || hand.fistOn !== on.id) [hand.fistOn, hand.fistSince] = [on?.id ?? null, null];
    if (!on) return;
    const { id, hit } = on;
    hand.fistSince ??= t;
    const held = t - hand.fistSince;
    if (held < FIST_S) return;
    if (hit) {
      this.events.push({ type: 'mute', id });
      this.strings = this.strings.map((x) => (x.id === id ? { ...x, hit: null } : x));
    }
    if (held < REMOVE_S) return void this.fading.set(id, (held - FIST_S) / (REMOVE_S - FIST_S));
    this.remove(id);
    hand.fistOn = hand.fistSince = null;
  }

  private pluck(present: { hand: Tracked; before: Tracked['tips'] | null }[], t: number): void {
    const held = new Set(this.hands.map((h) => h.pinch?.held?.id));
    const hits: { s: AirString; when: number; force: number; where: number }[] = [];
    for (const { hand } of present) {
      const { pinch } = hand;
      // Closed fingers play too, unless they are there for something else.
      const busy = pinch && (pinch.done || pinch.held || this.making?.includes(hand));
      const quiet = busy || t < hand.quietUntil;
      PLAYS.forEach(({ tip }, i) => {
        const now = hand.tips[i];
        for (const s of this.strings) {
          const key = `${s.id} ${tip}`;
          if (held.has(s.id)) hand.sides.delete(key);
          // A flick bends the finger, and a blurred one gets lost: where it was still counts for a moment.
          if (!now || held.has(s.id)) continue;
          const { off } = against(s.ends, now);
          if (Math.abs(off) < BAND) continue;
          const side = off > 0 ? 1 : -1;
          const from = hand.sides.get(key);
          hand.sides.set(key, { ...now, t, side });
          if (!from || from.side === side || quiet || t - from.t > GAP_S) continue;
          const was = against(s.ends, from).off;
          const k = was / (was - off);
          const { along } = against(s.ends, mix(from, now, k));
          const force =
            (apart(from, now) / Math.max(1e-3, t - from.t) / hand.size - SLOWEST) / (HARDEST - SLOWEST);
          if (along < TIPS || along > 1 - TIPS || force < 0) continue;
          hits.push({ s, when: from.t + k * (t - from.t), force: Math.min(1, force) ** 0.6, where: along });
        }
      });
    }
    hits.sort((a, b) => a.when - b.when);
    const first = hits[0]?.when ?? 0;
    let last = -SPREAD_S;
    for (const { s, when, force, where } of hits) {
      const present = this.strings.find((x) => x.id === s.id) ?? s;
      if (present.hit && when - present.hit.at < AGAIN_S) continue;
      last = Math.max(when - first, last + SPREAD_S);
      this.sound(present, force, where, last, when);
    }
  }
}

interface Fingers {
  /** Between the tips of thumb and index finger, in hand sizes. */
  gap: number;
  spot: Spot;
  /** The index finger is rolled in, as in a fist. */
  rolled: boolean;
}
function thumbToIndex(points: Point[], aspect: number): Fingers {
  const thumb: Point = points[4] ?? [0, 0];
  const index: Point = points[8] ?? [0, 0];
  // Seen from the front or from the side, one of these is foreshortened.
  const size = Math.max(0.02, handSize(points, aspect), 1.3 * distance(points[5], points[17], aspect));
  return {
    gap: distance(thumb, index, aspect) / size,
    spot: { x: ((thumb[0] + index[0]) / 2 - 0.5) * aspect, y: (thumb[1] + index[1]) / 2 },
    rolled: distance(index, points[5], aspect) < ROLLED * size,
  };
}
