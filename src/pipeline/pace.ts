import type { Place } from '../shared/ml-protocol';

/** Between looks while no hand is in view, and while an effect waits for one. */
const SELDOM_MS = 460;
const SOON_MS = 180;
/** After a hand was last seen. */
const AWAKE_MS = 3000;

/**
 * Decides which frames are searched for hands. Finding none costs as much as finding one, and most of the
 * time there is none, so then Cloak looks only twice a second.
 */
export class HandPace {
  private asked = -Infinity;
  private seen = -Infinity;

  found(now: number): void {
    this.seen = now;
  }

  /** `every`: look at each nth frame while a hand is there. `keen`: something on screen waits for a hand. */
  due(now: number, frame: number, every: number, keen: boolean): boolean {
    const awake = now - this.seen < AWAKE_MS;
    if (awake ? frame % every !== 0 : now - this.asked < (keen ? SOON_MS : SELDOM_MS)) return false;
    this.asked = now;
    return true;
  }
}

/** Slow for so long: it will not pass by itself. */
const SLOW_MS = 10_000;
/** After a change a model has to load and get going again. */
const SETTLE_MS = 5000;
const MEASURE_MS = 6000;
/** The other place must be this much better, or it was chance. */
const BETTER = 0.92;

/**
 * The hand and body models can run on the processor or on the graphics chip, and which is better depends on
 * the computer. When frames stay slow, this tries the other place once, for a few seconds, and keeps the
 * better one.
 */
export class PlaceTrial {
  private slowSince: number | null = null;
  private trial: {
    what: string;
    from: Place;
    step: 'before' | 'settle' | 'after';
    since: number;
    sum: number;
    n: number;
    before: number;
  } | null = null;

  constructor(
    public place: Place,
    /** It was tried before on this computer. */
    private done: boolean,
    private readonly keep: (place: Place) => void,
  ) {}

  /** Nothing else may change meanwhile. */
  get running(): boolean {
    return this.trial !== null;
  }

  /** `what` says what is on, since other effects take other times. */
  sample(now: number, ms: number, slow: boolean, what: string): void {
    if (this.done) return;
    const { trial: t } = this;
    if (!t) {
      this.slowSince = slow ? (this.slowSince ?? now) : null;
      if (this.slowSince !== null && now - this.slowSince > SLOW_MS)
        this.trial = { what, from: this.place, step: 'before', since: now, sum: 0, n: 0, before: 0 };
      return;
    }
    if (t.what !== what) {
      this.place = t.from;
      this.trial = this.slowSince = null;
      return;
    }
    if (t.step === 'settle') {
      if (now - t.since > SETTLE_MS) Object.assign(t, { step: 'after', since: now, sum: 0, n: 0 });
      return;
    }
    t.sum += ms;
    t.n++;
    if (now - t.since < MEASURE_MS) return;
    const mean = t.sum / t.n;
    if (t.step === 'before') {
      this.place = t.from === 'CPU' ? 'GPU' : 'CPU';
      Object.assign(t, { step: 'settle', since: now, before: mean });
      return;
    }
    if (mean > t.before * BETTER) this.place = t.from;
    this.done = true;
    this.trial = null;
    this.keep(this.place);
  }
}
