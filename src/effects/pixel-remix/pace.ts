/** Slower than this for so long, and it takes the next step. */
const SLOW_S = 0.045;
const PATIENCE_S = 3;
/** Which steps there are, in this order: squares in flight, half as much work, larger cells, no more improving. */
const [HALF, COARSE, REST] = [1, 2, 3];

/** What to do less of on a slow computer. */
export class Pace {
  /** Fewer pixels to fill while the cells fly. */
  simple = false;
  private step = 0;
  private mean = 0;
  private late = 0;
  private turn = 0;

  /** `slow`: Cloak has already found that this computer cannot keep up. */
  next(dt: number, slow: boolean): void {
    this.simple = slow;
    this.mean += (dt - this.mean) * 0.1;
    this.late = slow && this.mean > SLOW_S ? this.late + dt : 0;
    if (this.late < PATIENCE_S || this.step === REST) return;
    // Never back while it is on: going back and forth would be seen.
    this.step++;
    this.late = 0;
  }
  /** Whether to improve the answer this time. */
  polish(): boolean {
    this.turn++;
    return this.step === REST ? false : this.step < HALF || this.turn % 2 === 0;
  }
  get coarse(): boolean {
    return this.step >= COARSE;
  }
}
