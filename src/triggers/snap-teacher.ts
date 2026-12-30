import type { LessonState, SnapLesson, SnapSound } from '../shared/snap-lesson';

export const SNAPS = 5;
export const NOISE_S = 20;
/** Snaps closer than this are in each other's recording. */
const APART_MS = 900;
/** Without a snap for this long, something is wrong. */
const PATIENCE_MS = 25_000;
/** The sounds of the last moment are still on their way. */
const LATE_MS = 500;
/** Enough of the user's noises. */
const MAX_NOISES = 40;

export interface TeacherHost {
  onChange(state: LessonState | null): void;
  learn(snaps: SnapSound[], noises: SnapSound[]): Promise<SnapLesson>;
  /** The lesson helped: use these weights from now on. */
  keep(weights: NonNullable<SnapLesson['weights']>): void;
}

/** Leads through "Teach Cloak your snap": five snaps, then 20 seconds of any other noises. */
export class SnapTeacher {
  state: LessonState | null = null;
  private snaps: SnapSound[] = [];
  private noises: SnapSound[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private last = -Infinity;
  /** Changes with every lesson, for answers that come late. */
  private run = 0;

  constructor(
    private readonly host: TeacherHost,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** While it is true, snaps are examples and do nothing else. */
  get listening(): boolean {
    return this.state?.step === 'snaps' || this.state?.step === 'noises';
  }
  get busy(): boolean {
    return this.listening || this.state?.step === 'learning';
  }

  start(): void {
    this.stop();
    this.snaps = [];
    this.noises = [];
    this.last = -Infinity;
    this.count('');
  }

  /** Ends the lesson, or clears its result. */
  stop(): void {
    this.run++;
    clearTimeout(this.timer);
    this.set(null);
  }

  fail(why: string): void {
    if (!this.busy) return;
    this.stop();
    this.set({ step: 'failed', why });
  }

  /** A sudden sound was found; `sound` follows when the model has listened to it. */
  hear(sound: Promise<SnapSound>): void {
    // Nobody may be waiting for it any more.
    sound.catch(() => undefined);
    const { state, run } = this;
    if (!state || !this.listening) return;
    const early = this.now() - this.last < APART_MS;
    this.last = this.now();
    const { step } = state;
    if (step === 'snaps' && early) return this.count('A little slower: one snap each second');
    sound.then(
      (s) => {
        if (run !== this.run) return;
        // The answer may come when the next step has begun.
        if (step === 'noises') {
          if (this.noises.length < MAX_NOISES) this.noises.push(s);
        } else if (this.snaps.length < SNAPS) {
          this.snaps.push(s);
          if (this.snaps.length < SNAPS) this.count('');
          else this.makeNoise(NOISE_S);
        }
      },
      () => {
        if (run === this.run) this.fail('The sound model did not answer. Try again.');
      },
    );
  }

  private count(hint: string): void {
    this.set({ step: 'snaps', heard: this.snaps.length, of: SNAPS, hint });
    clearTimeout(this.timer);
    this.timer = setTimeout(
      () => this.fail('No snap heard for a while. Go closer to the microphone and try again.'),
      PATIENCE_MS,
    );
  }

  private makeNoise(left: number): void {
    clearTimeout(this.timer);
    this.set({ step: 'noises', left });
    this.timer = setTimeout(
      () => (left > 1 ? this.makeNoise(left - 1) : void this.learn()),
      left > 1 ? 1000 : 1000 + LATE_MS,
    );
  }

  private async learn(): Promise<void> {
    const { run } = this;
    this.set({ step: 'learning' });
    try {
      const { of, before, after, weights } = await this.host.learn(this.snaps, this.noises);
      if (run !== this.run) return;
      if (weights) this.host.keep(weights);
      this.set({ step: 'done', kept: weights !== null, of, before, after });
    } catch {
      if (run === this.run) this.fail('Learning did not work. Try again.');
    }
  }

  private set(state: LessonState | null): void {
    this.state = state;
    this.host.onChange(state);
  }
}
