/** Middle frequencies of the bands a sound is split into. */
const BANDS = [400, 800, 1500, 2500, 4000, 6000, 9000, 14_000];
/** SnapDetector reports a sound this long after its peak, give or take 40 ms. */
const DELAY_S = 0.22;
const SLACK_S = 0.04;
/** Stretches of time around the peak, in seconds, that show how the sound rises and dies away. */
const SPANS = [
  [-0.1, -0.02],
  [-0.02, -0.005],
  [0.005, 0.01],
  [0.01, 0.02],
  [0.02, 0.04],
  [0.04, 0.08],
  [0.08, 0.15],
] as const;

/** Running total of the energy in one band. */
function energy(x: Float32Array, hz: number, rate: number): Float64Array {
  const total = new Float64Array(x.length + 1);
  if (hz >= rate / 2) return total;
  const w = (2 * Math.PI * hz) / rate;
  const a = Math.sin(w) / 2;
  const c = Math.cos(w);
  let [x1, x2, y1, y2] = [0, 0, 0, 0];
  for (let n = 0; n < x.length; n++) {
    const v = x[n] ?? 0;
    const y = (a * v - a * x2 + 2 * c * y1 - (1 - a) * y2) / (1 + a);
    [x2, x1, y2, y1] = [x1, v, y1, y];
    total[n + 1] = (total[n] ?? 0) + y * y;
  }
  return total;
}

/**
 * How a sudden sound is made up: its share in each band, then its energy over time compared with its peak,
 * for all bands and for the high ones. Logarithms, so loudness does not matter. The sound ends DELAY_S after
 * the peak.
 */
export function snapShape(sound: Float32Array, rate: number): number[] {
  const log = (v: number, least: number): number => Math.max(least, Math.log10(v + 1e-9));
  let peak = 0;
  let steepest = -1;
  const from = Math.max(1, sound.length - Math.round((DELAY_S + SLACK_S) * rate));
  const to = sound.length - Math.round((DELAY_S - SLACK_S) * rate);
  for (let n = from; n < to; n++) {
    const step = Math.abs((sound[n] ?? 0) - (sound[n - 1] ?? 0));
    if (step > steepest) [steepest, peak] = [step, n];
  }
  const start = Math.max(0, peak - Math.round(0.125 * rate));
  const piece = sound.subarray(start, peak + Math.round(0.175 * rate));
  const bands = BANDS.map((hz) => energy(piece, hz, rate));
  const mean = (list: Float64Array[], a: number, b: number): number => {
    const at = (s: number): number =>
      Math.min(piece.length, Math.max(0, peak - start + Math.round(s * rate)));
    return list.reduce((s, e) => s + (e[at(b)] ?? 0) - (e[at(a)] ?? 0), 0) / ((b - a) * rate);
  };
  const share = bands.map((b) => mean([b], -0.005, 0.02));
  const all = share.reduce((s, v) => s + v, 0) + 1e-12;
  const high = bands.slice(3);
  const [top, topHigh] = [bands, high].map((l) => mean(l, -0.0025, 0.005) + 1e-12) as [number, number];
  return [
    ...share.map((v) => log(v / all, -4)),
    ...SPANS.flatMap(([a, b]) => [log(mean(bands, a, b) / top, -5), log(mean(high, a, b) / topHigh, -5)]),
  ];
}
