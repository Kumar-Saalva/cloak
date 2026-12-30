import { loadImage } from '../shared/library';

export const LINE_RATE = 48_000;
/** Longer sounds are cut. */
export const MAX_LINE_S = 6;
/** Loudness while it sounds, a little under ordinary speech, and the loudest single moment. */
const LOUDNESS = 0.1;
const PEAK = 0.5;
const SILENT = 0.01;

/** Cuts silence off both ends, limits the length and brings every recording to the same loudness. */
export function levelled(samples: Float32Array, rate: number): Float32Array<ArrayBuffer> {
  let peak = 0;
  for (const v of samples) peak = Math.max(peak, Math.abs(v));
  if (peak < 1e-4) return new Float32Array(0);
  const loud = (v: number): boolean => Math.abs(v) > peak * SILENT;
  const from = Math.max(0, samples.findIndex(loud) - Math.round(rate * 0.01));
  const to = Math.min(samples.findLastIndex(loud) + Math.round(rate * 0.05), from + MAX_LINE_S * rate);
  const out = samples.slice(from, to);
  // Pauses between words do not count as quiet.
  let [sum, n] = [0, 0];
  for (const v of out)
    if (Math.abs(v) > peak * 0.05) {
      sum += v * v;
      n++;
    }
  const gain = Math.min(LOUDNESS / Math.sqrt(sum / Math.max(1, n)), PEAK / peak);
  const [rise, fall] = [rate * 0.005, rate * 0.06];
  for (let i = 0; i < out.length; i++)
    out[i] = (out[i] ?? 0) * gain * Math.min(1, i / rise, (out.length - 1 - i) / fall);
  return out;
}

/** What is said on a snap: the user's own sound, or Cloak's. Only works in the extension's own pages. */
export async function loadLine(id: string): Promise<Float32Array<ArrayBuffer>> {
  const file = id ? await loadImage(id) : await (await fetch('/sounds/snap-line.ogg')).blob();
  if (!file) throw new Error('the sound is gone');
  return decodeLine(file);
}

export async function decodeLine(file: Blob): Promise<Float32Array<ArrayBuffer>> {
  const ctx = new OfflineAudioContext(1, 1, LINE_RATE);
  const sound = await ctx.decodeAudioData(await file.arrayBuffer());
  const mono = new Float32Array(Math.min(sound.length, 60 * LINE_RATE));
  for (let c = 0; c < sound.numberOfChannels; c++) {
    const from = sound.getChannelData(c);
    for (let i = 0; i < mono.length; i++) mono[i] = (mono[i] ?? 0) + (from[i] ?? 0) / sound.numberOfChannels;
  }
  const line = levelled(mono, LINE_RATE);
  if (!line.length) throw new Error('the file is silent');
  return line;
}
