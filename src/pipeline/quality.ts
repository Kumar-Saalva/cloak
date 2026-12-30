export interface Quality {
  /** Share of dust and sparkle points. */
  particles: number;
  /** Run the hand, body and body-part models at every nth opportunity. */
  secondaryEvery: number;
  /** Output size relative to the camera. */
  resolution: number;
  /** Full-size edge refinement. */
  refine: boolean;
}

/** What to do less of when drawing is slow, in the order it hurts least. */
const DRAWING: readonly Omit<Quality, 'secondaryEvery'>[] = [
  { particles: 1, resolution: 1, refine: true },
  { particles: 0.4, resolution: 1, refine: true },
  { particles: 0.4, resolution: 1, refine: false },
  { particles: 0.4, resolution: 0.75, refine: false },
];
/** The same when the time goes into waiting for the models. */
const RATES = [1, 2, 3] as const;
const MOST = { drawing: DRAWING.length - 1, models: RATES.length - 1 };
export const LOWEST = MOST.drawing + MOST.models;

/** Time per frame at 30 fps. */
const BUDGET_MS = 33;
/** Well below budget, so stepping up does not immediately overrun it again. */
const HEADROOM_MS = 20;
const DOWN_AFTER_MS = 1000;
const UP_AFTER_MS = 6000;
const MAX_UP_AFTER_MS = 60_000;

/** Steps quality down when frames run over budget, and back up when there is room to spare. */
export class QualityController {
  private readonly steps: (keyof typeof MOST)[] = [];
  private mean = 0;
  private waiting = 0;
  private overSince: number | null = null;
  private underSince: number | null = null;
  private upAfter = UP_AFTER_MS;
  private raisedAt = -Infinity;

  /** 0 is full quality. */
  get level(): number {
    return this.steps.length;
  }

  /** Frames take longer than they may, or would without the steps taken. */
  get slow(): boolean {
    return this.level > 1 || this.mean > BUDGET_MS;
  }

  get quality(): Quality {
    const drawing = DRAWING[this.count('drawing')] ?? DRAWING[0]!;
    return { ...drawing, secondaryEvery: RATES[this.count('models')] ?? 1 };
  }

  private count(kind: keyof typeof MOST): number {
    return this.steps.filter((s) => s === kind).length;
  }

  /** `waited`: how much of the time went into waiting for the models. */
  sample(now: number, ms: number, waited = 0): void {
    this.mean += (ms - this.mean) * 0.1;
    this.waiting += (waited - this.waiting) * 0.1;
    this.overSince = this.mean > BUDGET_MS ? (this.overSince ?? now) : null;
    this.underSince = this.mean < HEADROOM_MS ? (this.underSince ?? now) : null;
    if (this.overSince !== null && now - this.overSince > DOWN_AFTER_MS && this.level < LOWEST) {
      // Failing right after a step up means that step was a mistake: wait longer before the next try.
      if (now - this.raisedAt < 10_000) this.upAfter = Math.min(MAX_UP_AFTER_MS, this.upAfter * 2);
      const slowest = this.waiting > this.mean / 2 ? 'models' : 'drawing';
      const other = slowest === 'models' ? 'drawing' : 'models';
      this.steps.push(this.count(slowest) < MOST[slowest] ? slowest : other);
      this.overSince = this.underSince = null;
    } else if (this.underSince !== null && now - this.underSince > this.upAfter && this.level > 0) {
      this.steps.pop();
      this.raisedAt = now;
      this.overSince = this.underSince = null;
    }
  }
}
