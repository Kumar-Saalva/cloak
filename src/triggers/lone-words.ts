import { iSaid } from './i-said';
import { MicReader } from './mic-reader';

/**
 * Chrome's recogniser is made for sentences. Of a short word that is said on its own it often gives nothing at
 * all, or another word: of 54 memes said alone by six voices 16 were understood, and inside a sentence nearly
 * all. So a second recogniser hears each short utterance with a recorded "I said" before it: 41 of the 54.
 * Only the recogniser hears that. It goes neither into the call nor to the speakers.
 */

/** Louder than the background by this much, and than this at all, is a voice. Mean squares. */
const ONSET = 8;
const QUIETEST = 1e-5;
/** The background follows louder sound this slowly, per second, and quieter sound at once. */
const RISE = 1.6;
/** Quiet for this long is the end. */
const END_S = 0.3;
/** Anything longer is a sentence, which the first recogniser understands. */
const LONGEST_S = 1.5;
const SHORTEST_S = 0.08;
/** What was said just before it got loud: an "h" or an "f". */
const LEAD_S = 0.12;
const PAUSE_S = 0.06;
/** The recogniser wants the word as loud as the words before it. */
const LOUD = 0.35;
const MOST_GAIN = 12;

/** Turns the sound of a microphone into what the second recogniser hears: as long, and mostly silence. */
export class LoneWords {
  /** The last utterance is over and was a short one. */
  short = false;
  private readonly said: Float32Array;
  private readonly past: Float32Array;
  private readonly delay: number;
  /** Samples so far. */
  private n = 0;
  private floor = 1e-6;
  private from = -Infinity;
  private lastLoud = -Infinity;
  private speaking = false;
  /** Up to where the utterance is to be heard, once that is known. */
  private to = Infinity;
  private peak = 0;
  private gain = 0;

  constructor(private readonly rate: number) {
    this.said = iSaid(rate);
    this.delay = this.said.length + Math.round((PAUSE_S + LEAD_S) * rate);
    // As long as the longest block and the delay.
    this.past = new Float32Array(2 * rate);
  }

  push(samples: Float32Array): Float32Array<ArrayBuffer> {
    const { rate, past, said, delay } = this;
    const out = new Float32Array(samples.length);
    let power = 0;
    let top = 0;
    for (const v of samples) {
      power += v * v;
      top = Math.max(top, Math.abs(v));
    }
    power /= Math.max(1, samples.length);
    const seconds = samples.length / rate;
    const loud = power > Math.max(QUIETEST, this.floor * ONSET);
    this.floor = Math.max(1e-9, Math.min(power, this.floor * RISE ** seconds));
    if (loud) {
      this.lastLoud = this.n + samples.length;
      if (!this.speaking) {
        this.speaking = true;
        // Still at the last one: this belongs to it.
        if (this.n > this.to + delay || this.from === -Infinity) {
          this.from = this.n;
          this.peak = this.gain = 0;
        }
        this.to = Infinity;
        this.short = false;
      }
      this.peak = Math.max(this.peak, top);
    } else if (this.speaking && this.n - this.lastLoud > END_S * rate) {
      this.speaking = false;
      this.to = this.lastLoud + LEAD_S * rate;
      const length = this.lastLoud - this.from;
      this.short = length < LONGEST_S * rate && length > SHORTEST_S * rate;
    }
    for (let i = 0; i < samples.length; i++) {
      const at = this.n + i;
      past[at % past.length] = samples[i] ?? 0;
      const k = at - this.from;
      if (k < said.length) out[i] = said[k] ?? 0;
      else if (k >= said.length + PAUSE_S * rate && at - delay < this.to && k - delay < LONGEST_S * rate) {
        this.gain ||= Math.min(MOST_GAIN, LOUD / Math.max(1e-4, this.peak));
        const v = (past[(at - delay + past.length) % past.length] ?? 0) * this.gain;
        out[i] = Math.max(-1, Math.min(1, v));
      }
    }
    this.n += samples.length;
    return out;
  }
}

/** What came after "I said", or null if this is not from there. */
export function afterSaid(text: string): string | null {
  const m = /^\s*(?:i|eye|ice)\s*(?:said|say|says|sad|set)\b[\s,.:]*(.*)$/i.exec(text);
  return m?.[1]?.trim() || null;
}

/** The microphone as the second recogniser hears it. */
export class LoneMic {
  private words: LoneWords | null = null;
  private writer: WritableStreamDefaultWriter<AudioData> | null = null;
  private readonly mic: MicReader;

  constructor(open: () => Promise<MediaStreamTrack>) {
    this.mic = new MicReader(
      open,
      () => {
        let at = 0;
        let words: LoneWords | null = null;
        return (samples, rate) => {
          words ??= this.words = new LoneWords(rate);
          const data = words.push(samples);
          const { writer } = this;
          // Behind: sound that comes late is of no use.
          if (writer && (writer.desiredSize ?? 1) > -20)
            writer
              .write(
                new AudioData({
                  format: 'f32-planar',
                  sampleRate: rate,
                  numberOfFrames: data.length,
                  numberOfChannels: 1,
                  timestamp: (at / rate) * 1e6,
                  data,
                }),
              )
              .catch(() => undefined);
          at += data.length;
        };
      },
      () => undefined,
      () => undefined,
    );
  }

  /** Whether what was said last was a short utterance. */
  get short(): boolean {
    return this.words?.short === true;
  }

  open(): MediaStreamTrack {
    this.close();
    const track = new MediaStreamTrackGenerator({ kind: 'audio' });
    this.writer = track.writable.getWriter();
    this.mic.start();
    return track;
  }
  close(): void {
    this.mic.stop();
    this.writer?.close().catch(() => undefined);
    this.writer = this.words = null;
  }
}
