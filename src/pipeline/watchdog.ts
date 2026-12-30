/**
 * Fail-open decision: trips when 3 s of frames averaged under 10 fps of processing capacity, or all
 * failed. It measures time spent per frame rather than output fps because webcams legitimately drop
 * to ~10 fps in the dark, which is not Cloak's fault.
 */
export class Watchdog {
  private samples: { t: number; ms: number }[] = [];

  constructor(
    private readonly windowMs = 3000,
    private readonly maxFrameMs = 100,
  ) {}

  /** Returns true when processing should be abandoned. */
  sample(now: number, ms: number, ok: boolean): boolean {
    this.samples.push({ t: now, ms: ok ? ms : Math.max(ms, this.maxFrameMs * 2) });
    // Keep one sample older than the window so its full length counts as covered.
    while ((this.samples[1]?.t ?? now) <= now - this.windowMs) this.samples.shift();
    const first = this.samples[0];
    if (!first || now - first.t < this.windowMs) return false;
    const mean = this.samples.reduce((a, s) => a + s.ms, 0) / this.samples.length;
    return mean > this.maxFrameMs;
  }

  reset(): void {
    this.samples = [];
  }
}

/** Pauses after a failure, each longer than the last. The last one repeats. */
const PAUSE_MS = [10_000, 20_000, 40_000, 60_000];
/** After working for this long, a failure counts as the first one again. */
const GOOD_MS = 5 * 60_000;

/** Decides when to try again. There is always a next time. */
export class Retries {
  private failures = 0;
  private since = -Infinity;

  /** It works, or is tried again. */
  resumed(now: number): void {
    this.since = now;
  }

  /** The user asked for it, so earlier failures are forgotten. */
  reset(): void {
    this.failures = 0;
  }

  /** Returns how long to wait, in milliseconds. */
  failed(now: number): number {
    if (now - this.since > GOOD_MS) this.failures = 0;
    return PAUSE_MS[Math.min(this.failures++, PAUSE_MS.length - 1)] ?? 0;
  }
}
