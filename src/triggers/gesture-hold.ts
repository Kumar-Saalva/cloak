import type { GestureHit } from '../shared/ml-protocol';

const HOLD_MS = 500;
/** Results arrive at ~10 Hz and flicker, so a gesture survives short dropouts. */
const GRACE_MS = 250;
/** Below this the recogniser often confuses a relaxed hand with a sign. */
const MIN_SCORE = 0.55;

/** Fires once per held gesture; the hand must be lowered before it can fire again. */
export class GestureHold {
  private since: number | null = null;
  private seen = 0;
  private fired = false;

  constructor(
    private readonly gesture: string,
    private readonly holdMs = HOLD_MS,
  ) {}

  /** Whether the gesture that fired is still being made. */
  get held(): boolean {
    return this.fired;
  }

  update(hits: GestureHit[], now: number): boolean {
    if (hits.some((h) => h.name === this.gesture && h.score >= MIN_SCORE)) {
      this.since ??= now;
      this.seen = now;
    } else if (this.since !== null && now - this.seen > GRACE_MS) {
      this.since = null;
      this.fired = false;
    }
    if (this.since === null || this.fired || this.seen - this.since < this.holdMs) return false;
    this.fired = true;
    return true;
  }
}
