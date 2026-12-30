/**
 * A plucked string after Karplus and Strong, with the additions of Jaffe and Smith (1983): a burst of noise goes
 * round in a loop as long as one period, and gets duller each time. Made whole, before it is played: a loop of
 * Web Audio delays cannot be shorter than 128 samples, which is too long for high notes.
 */
export interface Pluck {
  frequency: number;
  /** 0..1: how fast the finger was. Louder and brighter. */
  force: number;
  /** 0..1: where on the string. Near an end it sounds thinner. */
  where: number;
  /** At most this long. */
  seconds?: number;
}

/** Seconds until a note is a thousand times quieter: long for low notes. */
const ringing = (f: number): number => Math.max(1.1, Math.min(4.5, 4.5 * (131 / f) ** 0.45));
const LONGEST_S = 3;
const FADE_S = 0.08;

/** The same noise for each note, so that a string always sounds like itself. */
function noise(seed: number): () => number {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) | 0;
    return s / 0x80000000;
  };
}

export function renderPluck(
  { frequency: f, force, where, seconds: most = LONGEST_S }: Pluck,
  rate: number,
): Float32Array<ArrayBuffer> {
  const seconds = Math.min(most, ringing(f) * 0.9);
  const out = new Float32Array(Math.round(seconds * rate));
  const w = (2 * Math.PI * f) / rate;
  const period = rate / f;

  // What is lost each time round: high notes would die at once with the plain mean of two samples.
  const dull = 0.5 - 0.3 * Math.min(1, f / 1400);
  const loss = Math.hypot(1 - dull + dull * Math.cos(w), dull * Math.sin(w));
  const keep = Math.min(0.99999, 10 ** (-3 / (f * ringing(f))) / loss);
  // How long that filter holds the note up, in samples, and an all-pass for what is left of the period.
  const held = Math.atan2(dull * Math.sin(w), 1 - dull + dull * Math.cos(w)) / w;
  const n = Math.floor(period - held - 0.3);
  const rest = period - held - n;
  const c = Math.sin(((1 - rest) * w) / 2) / Math.sin(((1 + rest) * w) / 2);

  // The pluck: noise, softer for a slow finger, without the overtones that have a rest where it touched.
  const random = noise(Math.round(f * 7) | 1);
  const line = new Float32Array(n);
  const soft = Math.exp((-2 * Math.PI * (900 + force * 7500)) / rate);
  let low = 0;
  for (let i = 0; i < n; i++) line[i] = low = random() * (1 - soft) + low * soft;
  const comb = Math.max(1, Math.round(n * Math.min(0.5, Math.max(0.08, Math.min(where, 1 - where)))));
  const struck = line.map((v, i) => v - (line[(i - comb + n) % n] ?? 0));
  const mean = struck.reduce((s, v) => s + v, 0) / n;
  for (let i = 0; i < n; i++) line[i] = (struck[i] ?? 0) - mean;

  let before = 0;
  let x1 = 0;
  let y1 = 0;
  let loudest = 0;
  for (let i = 0, at = 0; i < out.length; i++) {
    const v = line[at] ?? 0;
    out[i] = v;
    const size = Math.abs(v);
    if (size > loudest) loudest = size;
    const mixed = keep * ((1 - dull) * v + dull * before);
    before = v;
    y1 = c * mixed + x1 - c * y1;
    x1 = mixed;
    line[at] = y1;
    if (++at === n) at = 0;
  }

  // No clicks at either end.
  const gain = (0.25 + 0.75 * force) / Math.max(1e-6, loudest);
  const fade = FADE_S * rate;
  for (let i = 0; i < out.length; i++)
    out[i] = (out[i] ?? 0) * gain * Math.min(1, i / 24, (out.length - 1 - i) / fade);
  return out;
}

/** A small room: noise that dies away. */
export function renderRoom(rate: number, seconds = 0.8): Float32Array<ArrayBuffer> {
  const random = noise(77);
  const out = new Float32Array(Math.round(seconds * rate));
  const less = Math.exp(-6.5 / out.length);
  for (let i = 0, low = 0, loud = 1; i < out.length; i++, loud *= less) {
    low += (random() - low) * 0.35;
    out[i] = low * loud;
  }
  return out;
}
