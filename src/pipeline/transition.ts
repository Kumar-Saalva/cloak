/**
 * Linear 0..1 progress into a mode. Shaders shape it, and because everything they draw depends only on
 * this number, running it backwards plays any transition exactly in reverse.
 */
export class Progress {
  value = 0;

  /** Time is passed in as steps, so a transition waits while a model is still loading. */
  advance(active: boolean, dtMs: number, durationMs: number): number {
    const step = dtMs / Math.max(1, durationMs);
    this.value = Math.min(1, Math.max(0, this.value + (active ? step : -step)));
    return this.value;
  }
}
