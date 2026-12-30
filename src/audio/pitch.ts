export interface VoiceShaper {
  /** How late the sound is, in samples. */
  readonly delay: number;
  /** Fills `out` with `input`, `ratio` times as high, from a throat that sounds `throat` times as small. */
  process(input: Float32Array, out: Float32Array, ratio: number, throat: number): void;
}

/**
 * Raises or lowers a voice 40 ms late, and apart from that makes the throat sound smaller or larger. People
 * with a deep voice have a somewhat larger throat, not one that is as much larger as the voice is deeper; that
 * mismatch is what makes a voice sound like a tape at the wrong speed.
 *
 * It finds the beats of the voice, cuts out each one with its surroundings, and lays them down again closer
 * together or further apart (PSOLA). Each piece is played faster or slower for the throat.
 *
 * Its source text runs inside an AudioWorklet, so it must not use anything from outside of itself.
 */
export function createShaper(rate: number): VoiceShaper {
  const size = 16384;
  const mask = size - 1;
  const ring = new Float32Array(size);
  /** The same without its high sounds, in which the beats are easier to see. */
  const soft = new Float32Array(size);
  const made = new Float32Array(size);
  const ms = (n: number): number => Math.round((rate * n) / 1000);
  // Voices between 65 and 420 beats a second.
  const [shortest, longest] = [Math.floor(rate / 420), Math.ceil(rate / 65)];
  const step = Math.max(1, Math.round(rate / 8000));
  const scores = new Float32Array(Math.ceil((longest - shortest) / step) + 1);
  const softness = 1 - Math.exp((-2 * Math.PI * 970) / rate);
  // A piece reaches one beat to both sides, and the beat after it must have been heard: enough down to 75 Hz.
  const delay = ms(40);

  let write = 0;
  let [low, lower] = [0, 0];
  let looked = 0;
  /** Time between two beats, and whether there are any: "sss" has none. */
  let period = ms(8);
  let voiced = false;
  /** The last two beats found, how far apart they are, and whether they are real. */
  let [before, mark, beat, real] = [0, 0, ms(8), false];
  /** Where the next piece goes. */
  let next = 0;

  /** How alike two stretches of `n` samples are, 1 = the same. */
  const alike = (i: number, j: number, n: number, by: number): number => {
    let xy = 0;
    let xx = 1e-7;
    let yy = 1e-7;
    for (let k = 0; k < n; k += by) {
      const x = soft[(i + k) & mask]!;
      const y = soft[(j + k) & mask]!;
      xy += x * y;
      xx += x * x;
      yy += y * y;
    }
    return xy / Math.sqrt(xx * yy);
  };
  /** How alike the last moments are to those `lag` samples before them. */
  const repeats = (lag: number, by: number): number => {
    const n = Math.max(ms(18), lag);
    return alike(write - n, write - n - lag, n, by);
  };
  const findPeriod = (): void => {
    let [best, at] = [0, 0];
    scores.forEach((_, i) => {
      const s = (scores[i] = repeats(shortest + i * step, step));
      if (s > best) [best, at] = [s, i];
    });
    voiced = best >= (voiced ? 0.4 : 0.55);
    if (!voiced) return;
    const isTop = (i: number): boolean => scores[i]! >= scores[i - 1]! && scores[i]! >= scores[i + 1]!;
    const first = (ok: (i: number) => boolean): number => {
      for (let i = 1; i < scores.length - 1; i++) if (isTop(i) && ok(i)) return i;
      return -1;
    };
    // A voice glides, so a distance near the last one goes before a slightly better one elsewhere.
    const near = first(
      (i) => Math.abs(shortest + i * step - period) < period * 0.12 && scores[i]! > best * 0.8,
    );
    const early = near > 0 ? near : first((i) => scores[i]! > best * 0.9);
    if (early > 0) at = early;
    // Two beats are as alike as one. So when a part of the distance is about as good, that is the beat.
    for (const parts of [3, 2]) {
      const i = Math.round(((shortest + at * step) / parts - shortest) / step);
      if (i < 1 || i > scores.length - 2) continue;
      const top = [i - 1, i, i + 1].reduce((a, b) => (scores[b]! > scores[a]! ? b : a));
      if (scores[top]! <= best * 0.9) continue;
      at = top;
      break;
    }
    const middle = shortest + at * step;
    let top = -2;
    for (let lag = middle - step; lag <= middle + step; lag++) {
      const s = repeats(lag, 2);
      if (s > top) [top, period] = [s, lag];
    }
  };
  /** Goes on to the next beat: about one period later, where the sound looks like it did at the last one. */
  const nextBeat = (): void => {
    const p = voiced ? period : ms(6);
    let to = mark + p;
    const [m, reach] = [Math.round(mark), Math.round(p * 0.12)];
    // With a very low voice, the end of the next beat may still be missing.
    const half = Math.min(Math.round(p * 0.6), write - 1 - m - p - reach);
    if (voiced && real && half > p * 0.2) {
      let top = -2;
      for (let d = -reach; d <= reach; d++) {
        const s = alike(m + p + d - half, m - half, half * 2, 6) - (0.002 * Math.abs(d)) / reach;
        if (s > top) [top, to] = [s, m + p + d];
      }
    }
    [before, mark, beat, real] = [mark, to, to - mark, voiced];
  };
  const sample = (place: number): number => {
    const i = Math.floor(place);
    const a = ring[i & mask]!;
    return a + (ring[(i + 1) & mask]! - a) * (place - i);
  };
  /** Lays down one piece around `next`, if it has to be there by `now`. As late as possible: then most is known. */
  const lay = (now: number, ratio: number, throat: number): boolean => {
    const speed = real ? throat : 1 + (throat - 1) * 0.6;
    const half = Math.min(beat / speed, delay * 0.45);
    if (next - half > now + 1) return false;
    // Pieces that overlap otherwise than before add up to less: 2 dB with real voices.
    const gain = 1.26 * (real ? Math.sqrt(Math.min(1, speed / ratio)) : 1);
    // Between two beats it takes some of each, so that none is heard twice in the same way.
    const share = real ? (next - before) / beat : next - before > beat / 2 ? 1 : 0;
    for (let o = Math.ceil(next - half); o <= next + half; o++) {
      const d = (o - next) * speed;
      const part = mark + d < write - 2 ? share : 0;
      let v = part < 1 ? sample(before + d) * (1 - part) : 0;
      if (part > 0) v += sample(mark + d) * part;
      made[o & mask]! += v * (0.5 + 0.5 * Math.cos((Math.PI * (o - next)) / half)) * gain;
    }
    next += real ? beat / ratio : half;
    return true;
  };

  return {
    delay,
    process(input, out, ratio, throat) {
      for (let n = 0; n < out.length; n++) {
        const v = input[n] ?? 0;
        ring[write & mask] = v;
        low += (v - low) * softness;
        lower += (low - lower) * softness;
        soft[write & mask] = lower;
        write++;
        if (write - looked >= ms(5)) {
          looked = write;
          findPeriod();
        }
        const now = write - delay;
        if (next < now) next = mark = before = now;
        do while (mark < next) nextBeat();
        while (lay(now, ratio, throat));
        const w = made[now & mask]!;
        const over = Math.abs(w) - 0.8;
        // Bends the loudest moments, which would crackle if they were cut off.
        out[n] = over > 0 ? Math.sign(w) * (0.8 + 0.2 * Math.tanh(over / 0.2)) : w;
        made[now & mask] = 0;
      }
    },
  };
}

export const PITCH = 'cloak-pitch';
/** The whole worklet as text, because Meet's page may not load scripts from an extension. */
export const pitchSource = (): string => `
const createShaper = ${createShaper.toString()};
registerProcessor('${PITCH}', class extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return ['ratio', 'throat'].map((name) => (
      { name, defaultValue: 1, minValue: 0.25, maxValue: 4, automationRate: 'k-rate' }));
  }
  constructor() {
    super();
    this.shapers = [];
    this.on = true;
    this.port.onmessage = () => (this.on = false);
  }
  process([input], [output], { ratio, throat }) {
    output.forEach((out, c) => {
      this.shapers[c] ??= createShaper(sampleRate);
      this.shapers[c].process(input[c] ?? new Float32Array(out.length), out, ratio[0], throat[0]);
    });
    return this.on;
  }
});`;
