import type { Expressions } from '../shared/ml-protocol';

/** Movements of the face that can start something. */
export type ExpressionName = 'blinks' | 'mouth' | 'brow' | 'smile';
/** What the calibration measures: values at rest and at full movement. */
export type Channel = 'blink' | 'jaw' | 'brow' | 'smile';
export type Calibration = Record<Channel, [rest: number, full: number]>;

/** For people who have not calibrated. */
export const TYPICAL: Calibration = {
  blink: [0.12, 0.65],
  jaw: [0.03, 0.6],
  brow: [0.08, 0.7],
  smile: [0.08, 0.8],
};
/** A movement smaller than this cannot be told from talking. */
const LEAST = 0.15;

const channel = (e: Expressions, c: Channel): number =>
  c === 'blink' ? (e.blinkLeft + e.blinkRight) / 2 : e[c];

/** Turns the model's numbers into how far this person moves: 0 at rest, 1 at the most they can. */
export function calibrated(e: Expressions, by: Calibration): Expressions {
  const fit = (v: number, c: Channel): number => {
    const [rest, full] = by[c];
    return Math.min(1, Math.max(0, (v - rest) / Math.max(LEAST, full - rest)));
  };
  return {
    ...e,
    blinkLeft: fit(e.blinkLeft, 'blink'),
    blinkRight: fit(e.blinkRight, 'blink'),
    jaw: fit(e.jaw, 'jaw'),
    brow: fit(e.brow, 'brow'),
    smile: fit(e.smile, 'smile'),
  };
}

/** Seconds for each step. Closing the eyes comes last, since nobody can read the next line then. */
export const STEPS: readonly { channel: Channel | null; say: string; seconds: number }[] = [
  { channel: null, say: 'Look at the camera and relax your face', seconds: 2.4 },
  { channel: 'jaw', say: 'Open your mouth wide', seconds: 1.9 },
  { channel: 'brow', say: 'Raise your eyebrows', seconds: 1.9 },
  { channel: 'smile', say: 'Smile', seconds: 1.9 },
  { channel: 'blink', say: 'Close your eyes', seconds: 1.9 },
];
/** People need a moment to read and react. */
const REACT_S = 0.7;

const quantile = (values: number[], q: number): number =>
  values.sort((a, b) => a - b)[Math.floor((values.length - 1) * q)] ?? 0;

/** Ten seconds of making faces. */
export class CalibrationRun {
  private readonly seen = STEPS.map((): Expressions[] => []);
  constructor(private readonly start: number) {}

  /** The step at this time, or null when it is over. */
  step(now: number): (typeof STEPS)[number] | null {
    return STEPS[this.index(now)[0]] ?? null;
  }
  private index(now: number): [step: number, into: number] {
    let into = (now - this.start) / 1000;
    let i = 0;
    for (; i < STEPS.length && into >= STEPS[i]!.seconds; i++) into -= STEPS[i]!.seconds;
    return [i, into];
  }

  add(e: Expressions, now: number): void {
    const [i, into] = this.index(now);
    if (into > REACT_S) this.seen[i]?.push(e);
  }

  /** `missed` names the movements that were too small to use; those keep typical values. */
  result(): { calibration: Calibration; missed: Channel[] } | null {
    const [rest = [], ...moves] = this.seen;
    if (rest.length < 5) return null;
    const calibration = { ...TYPICAL };
    const missed: Channel[] = [];
    moves.forEach((frames, i) => {
      const c = STEPS[i + 1]!.channel!;
      const low = quantile(
        rest.map((e) => channel(e, c)),
        0.5,
      );
      const high = quantile(
        frames.map((e) => channel(e, c)),
        0.7,
      );
      if (frames.length < 5 || high - low < LEAST) missed.push(c);
      else calibration[c] = [+low.toFixed(3), +high.toFixed(3)];
    });
    return { calibration, missed };
  }
}

/** Movement needed to start, and to end again. */
const LEVELS: Record<Channel, [on: number, off: number]> = {
  blink: [0.6, 0.4],
  jaw: [0.6, 0.35],
  brow: [0.65, 0.35],
  smile: [0.6, 0.35],
};
/** Talking opens the mouth too, but rarely this wide for this long. */
const HOLD_MS: Record<Channel, number> = { blink: 0, jaw: 250, brow: 180, smile: 400 };
/** One blink of a pair, and the pair. */
const BLINK_MS = 350;
const PAIR_MS = 750;
const REST_MS = 1500;

export interface ExpressionEvents {
  start(name: ExpressionName): void;
  end(name: ExpressionName): void;
}

/** Watches calibrated expressions and tells when one starts and ends. */
export class ExpressionWatcher {
  private readonly on = new Map<Channel, boolean>();
  private readonly since = new Map<Channel, number>();
  private closedAt: number | null = null;
  private lastBlink = -Infinity;
  private quietUntil = 0;

  constructor(private readonly events: ExpressionEvents) {}

  update(e: Expressions, now: number): void {
    for (const [c, name] of [
      ['jaw', 'mouth'],
      ['brow', 'brow'],
      ['smile', 'smile'],
    ] as const) {
      const [start, end] = LEVELS[c];
      const v = e[c];
      if (this.on.get(c)) {
        if (v > end) continue;
        this.on.set(c, false);
        this.events.end(name);
      } else if (v < start) this.since.delete(c);
      else {
        const since = this.since.get(c) ?? now;
        this.since.set(c, since);
        if (now - since < HOLD_MS[c]) continue;
        this.since.delete(c);
        this.on.set(c, true);
        this.events.start(name);
      }
    }
    // Both eyes, so that a wink is not a blink.
    const v = Math.min(e.blinkLeft, e.blinkRight);
    const [shut, open] = LEVELS.blink;
    if (v > shut) this.closedAt ??= now;
    else if (v < open && this.closedAt !== null) {
      const quick = now - this.closedAt < BLINK_MS;
      if (quick && this.closedAt - this.lastBlink < PAIR_MS && now > this.quietUntil) {
        this.events.start('blinks');
        this.quietUntil = now + REST_MS;
        this.lastBlink = -Infinity;
      } else this.lastBlink = quick ? this.closedAt : -Infinity;
      this.closedAt = null;
    }
  }

  /** The face is gone, or watching stopped: nothing may stay on. */
  reset(): void {
    for (const [c, on] of this.on) if (on) this.events.end(c === 'jaw' ? 'mouth' : (c as ExpressionName));
    this.on.clear();
    this.since.clear();
    this.closedAt = null;
  }
}

/** Tells the user, and nobody else, that their eyes have been closed for a while. */
export class Nudge {
  private closedAt: number | null = null;
  private told = -Infinity;

  /** True when it is time to say something. */
  update(e: Expressions, now: number, seconds: number): boolean {
    if (Math.min(e.blinkLeft, e.blinkRight) < 0.55) {
      this.closedAt = null;
      return false;
    }
    this.closedAt ??= now;
    if (now - this.closedAt < seconds * 1000 || now - this.told < 4000) return false;
    this.told = now;
    return true;
  }
  reset(): void {
    this.closedAt = null;
  }
}
