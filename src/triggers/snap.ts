import type { SnapAnswer } from '../shared/ml-protocol';
import type { SnapSound } from '../shared/snap-lesson';
import { MicReader } from './mic-reader';

/** One analysis step. A finger snap rises within one or two of these. */
const BLOCK_MS = 5;
/** Snaps are bright: most of their energy lies above this, most of a voice's below. */
const SPLIT_HZ = 2000;
/** Energy over the background needed to start looking: 10 times = 10 dB. */
const ONSET = 10;
/** Quietest snap that counts, as mean square of the high band (about -57 dBFS). */
const MIN_PEAK = 2e-6;
/** The rise from background to near peak must fit in this many blocks... */
const RISE = 3;
/** ...the sound must have died away by here... */
const DECAY = 100 / BLOCK_MS;
/** ...and it must stay quiet until here, or it was the start of a word or a run of key presses. */
const AFTER = 220 / BLOCK_MS;
/** Quiet needed before it, for the same reason. */
const BEFORE = 120 / BLOCK_MS;
/** Echoes of a sound are not another one. A snap that counts gets a longer pause, in CommandRouter. */
const COOLDOWN = 200 / BLOCK_MS;

/**
 * What the quiet before and after may reach, as a share of the peak, and how little of a snap may be bright.
 * The loose limits are for somebody whose snap Cloak has learned: the classifier can then judge more sounds.
 */
export interface Limits {
  before: number;
  after: number;
  bright: number;
}
export const STRICT: Limits = { before: 0.15, after: 0.15, bright: 0.25 };
export const LOOSE: Limits = { before: 0.5, after: 0.3, bright: 0.05 };

interface Block {
  high: number;
  low: number;
}

/** Second-order filter at SPLIT_HZ. */
function butterworth(sampleRate: number, pass: 'high' | 'low'): (x: number) => number {
  const w = (2 * Math.PI * SPLIT_HZ) / sampleRate;
  const alpha = Math.sin(w) / Math.SQRT2;
  const a0 = 1 + alpha;
  const sign = pass === 'high' ? 1 : -1;
  const b0 = (1 + sign * Math.cos(w)) / 2 / a0;
  const b1 = -2 * sign * b0;
  const a1 = (-2 * Math.cos(w)) / a0;
  const a2 = (1 - alpha) / a0;
  let z1 = 0;
  let z2 = 0;
  return (x) => {
    const y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b0 * x - a2 * y;
    return y;
  };
}

/**
 * Finds finger snaps in raw microphone samples: a sudden bright burst that dies within 100 ms, with
 * quiet on both sides. Clicks, typing and taps look the same, so this only finds candidates; SnapListener
 * has a model trained on real sounds confirm each one. The limits are loose, because a snap lost here is lost.
 */
export class SnapDetector {
  private readonly blocks: Block[] = [];
  private readonly size: number;
  private readonly highPass: (x: number) => number;
  private readonly lowPass: (x: number) => number;
  private acc = { high: 0, low: 0, n: 0 };
  private floor: Block = { high: 1e-7, low: 1e-7 };
  private index = 0;
  private lastSnap = -Infinity;

  constructor(
    sampleRate: number,
    /** May change at any time. */
    public limits: Limits = STRICT,
  ) {
    this.size = Math.round((sampleRate * BLOCK_MS) / 1000);
    this.highPass = butterworth(sampleRate, 'high');
    this.lowPass = butterworth(sampleRate, 'low');
  }

  /**
   * Returns true when a snap was confirmed, which is about 0.25 s after it happened. `strict` then tells
   * whether it keeps within the strict limits too.
   */
  strict = false;
  push(samples: Float32Array): boolean {
    let found = false;
    for (const x of samples) {
      this.acc.high += this.highPass(x) ** 2;
      this.acc.low += this.lowPass(x) ** 2;
      if (++this.acc.n < this.size) continue;
      found = this.block({ high: this.acc.high / this.size, low: this.acc.low / this.size }) || found;
      this.acc = { high: 0, low: 0, n: 0 };
    }
    return found;
  }

  private block(b: Block): boolean {
    this.index++;
    this.blocks.push(b);
    // Follows a rising background slowly (seconds) and a falling one quickly.
    for (const k of ['high', 'low'] as const) {
      const rate = b[k] < this.floor[k] ? 0.2 : 0.004;
      this.floor[k] += (Math.min(b[k], this.floor[k] * 8) - this.floor[k]) * rate;
      this.floor[k] = Math.max(this.floor[k], 1e-9);
    }
    const length = BEFORE + AFTER;
    if (this.blocks.length > length) this.blocks.shift();
    if (this.blocks.length < length || this.index - this.lastSnap < COOLDOWN) return false;
    if (!this.isSnap(this.limits)) return false;
    this.strict = this.isSnap(STRICT);
    this.lastSnap = this.index;
    return true;
  }

  /** Judges the block at position BEFORE as the peak of a snap, with its past and future known. */
  private isSnap({ before, after, bright }: Limits): boolean {
    const { blocks } = this;
    const peak = blocks[BEFORE];
    if (!peak || peak.high < MIN_PEAK || peak.high < this.floor.high * ONSET) return false;
    const highs = blocks.map((b) => b.high);
    if (Math.max(...highs) > peak.high) return false;
    if (peak.high < peak.low * bright) return false;
    const quiet = (share: number): number => Math.max(this.floor.high * 8, peak.high * share);
    // Room echo dies away gradually, so the decay is judged by its end, not at every step.
    if (highs.slice(0, BEFORE - RISE).some((v) => v > quiet(before))) return false;
    if (highs.slice(BEFORE + DECAY).some((v) => v > quiet(after))) return false;
    // A hiss like "s" also stays bright for long; a snap has lost much of its energy after 40 ms.
    if ((highs[BEFORE + 8] ?? 0) > peak.high * 0.5) return false;
    // A voiced sound right before or after means speech.
    const hum = Math.max(this.floor.low * 10, peak.high * 4);
    const around = [...blocks.slice(0, BEFORE - RISE), ...blocks.slice(BEFORE + DECAY)];
    return around.every((b) => b.low < hum);
  }
}

/**
 * How sure the classifier must be, for a sensitivity of 0..1. In the middle, 74% of 1611 recorded snaps, down
 * to quiet ones, get through both steps (64% to 78% over the range), 1.8% of other sudden sounds, mostly
 * claps, and 2 of 432 tongue clicks. On clips that the weights were not fitted on the classifier does as well.
 */
export const confirmAt = (sensitivity: number): number => 0.86 - 0.36 * sensitivity;
/** The same as a raw score, at medium sensitivity: what a lesson is fitted for. */
export const LESSON_AT = Math.log(confirmAt(0.5) / (1 - confirmAt(0.5)));
/** The classifier hears this much before a candidate, and SnapDetector's delay after it. */
const HEARD_S = 1;
/** Loading the classifier takes a few seconds, once. */
const LOAD_MS = 60_000;

type Judged = Extract<SnapAnswer, { score: number }>;
export interface SnapHost {
  openMic(): Promise<MediaStreamTrack>;
  judge(samples: Float32Array<ArrayBuffer>, rate: number, timeoutMs: number): Promise<Judged>;
  sensitivity(): number;
  /** Cloak has learned this user's snap, so the first step may be loose. */
  taught(): boolean;
  /** During a lesson each sound is an example, and nothing happens. */
  lesson(): ((sound: Promise<SnapSound>) => void) | null;
  onSnap(): void;
  onError(e: unknown): void;
}

/** Listens for snaps on its own copy of the microphone, never on call audio. */
export class SnapListener {
  private wanted = false;
  private readonly mic = new MicReader(
    async () => {
      await this.host.judge(new Float32Array(16_000), 16_000, LOAD_MS);
      return this.host.openMic();
    },
    () => this.listener(),
    () => (this.open = true),
    (e) => {
      this.open = false;
      this.host.onError(e);
    },
  );
  /** Whether sounds arrive. */
  open = false;

  constructor(private readonly host: SnapHost) {}

  configure(on: boolean): void {
    if (on === this.wanted) return;
    this.wanted = on;
    this.open = false;
    if (on) this.mic.start();
    else this.mic.stop();
  }

  /** Another microphone was chosen. */
  restart(): void {
    if (this.wanted) this.mic.start();
  }

  private listener(): (samples: Float32Array, rate: number) => void {
    let detector: SnapDetector | null = null;
    let heard = new Float32Array();
    return (samples, rate) => {
      detector ??= new SnapDetector(rate);
      if (heard.length !== rate * HEARD_S) heard = new Float32Array(rate * HEARD_S);
      heard.copyWithin(0, samples.length);
      heard.set(samples.subarray(-heard.length), Math.max(0, heard.length - samples.length));
      const { host } = this;
      const lesson = host.lesson();
      detector.limits = lesson || host.taught() ? LOOSE : STRICT;
      if (!detector.push(samples)) return;
      const { strict } = detector;
      const answer = host.judge(heard.slice(), rate, 2000);
      if (lesson) return lesson(answer.then(({ labels, shape }) => ({ labels, shape, strict })));
      // Not awaited: samples keep arriving. Without an answer it does not count, as false alarms are worse.
      answer.then(
        ({ score }) => {
          if (score >= confirmAt(host.sensitivity()) && this.wanted && !host.lesson()) host.onSnap();
        },
        () => undefined,
      );
    };
  }
}
