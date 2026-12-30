import type { Mask, MaskImage } from '../shared/ml-protocol';
import { patches, vote } from './patches';

/** Colours are sorted into this many steps per channel. */
const N = 24;
/** Part of the frame that the cloth must fill while it is scanned: left, top, right, bottom. */
const BOX = [0.4, 0.42, 0.6, 0.72] as const;
/** Folds and other light: the cloth's colours count at these brightnesses too, with this weight. */
const SHADES = [
  [0.72, 0.35],
  [0.86, 0.7],
  [1, 1],
  [1.12, 0.7],
  [1.24, 0.35],
] as const;
/** Smaller patches, as a share of the frame, are not the cloth: an eye, a highlight in the hair. */
const SMALLEST = 0.02;
/** Gaps in the cloth up to this share of it are filled: stripes, prints, a deep fold. */
const LARGEST_GAP = 0.35;
/** More of the person than this in the cloth's colours, and scanning cannot tell them apart. */
export const TOO_ALIKE = 0.12;

const step = (v: number): number => Math.min(N - 1, (v * N) >> 8);
const cell = (r: number, g: number, b: number): number => (step(r) * N + step(g)) * N + step(b);

/** Spreads each count over neighbouring colours, one channel after the other. */
function blur(counts: Float32Array, rounds: number): Float32Array {
  let from = counts;
  for (let round = 0; round < rounds; round++)
    for (const s of [1, N, N * N]) {
      const to = new Float32Array(from.length);
      for (let i = 0; i < from.length; i++) {
        const k = Math.floor(i / s) % N;
        to[i] =
          (from[i] ?? 0) * 0.5 +
          (k ? (from[i - s] ?? 0) : (from[i] ?? 0)) * 0.25 +
          (k < N - 1 ? (from[i + s] ?? 0) : (from[i] ?? 0)) * 0.25;
      }
      from = to;
    }
  return from;
}

/** A few stray pixels are not a person: fewer than this do not count in full. About 3% of a frame, in all SHADES. */
const FEWEST = 3500;
/** A colour this many times rarer than the cloth's main one still counts fully: a narrow stripe. */
const RARE = 60;

/** For each colour, 0..255: how much more typical it is of the cloth than of the person. */
function learn(cloth: Float32Array, person: Float32Array | null): Uint8Array<ArrayBuffer> {
  const c = blur(cloth, 2);
  const p = person && blur(person, 1);
  const sum = (v: Float32Array): number =>
    Math.max(
      1e-6,
      v.reduce((a, b) => a + b, 0),
    );
  const [cs, ps] = [sum(c), p ? Math.max(FEWEST, sum(p)) : 1];
  const peak = c.reduce((a, b) => Math.max(a, b), 0) / cs;
  const out = new Uint8Array(N ** 3);
  for (let i = 0; i < out.length; i++) {
    const own = (c[i] ?? 0) / cs;
    const other = p ? (p[i] ?? 0) / ps : 0;
    out[i] = 255 * Math.min(1, (own / peak) * RARE) * (own / (own + other + 1e-6));
  }
  return out;
}

const add = (counts: Float32Array, r: number, g: number, b: number, times = 1): void => {
  for (const [light, weight] of SHADES) {
    const i = cell(Math.min(255, r * light), Math.min(255, g * light), Math.min(255, b * light));
    counts[i] = (counts[i] ?? 0) + weight * times;
  }
};

/** From a colour the user chose by hand. */
export function tableFromColour(hex: string): Uint8Array<ArrayBuffer> {
  const n = parseInt(hex.slice(1), 16) || 0;
  const counts = new Float32Array(N ** 3);
  for (let light = 0.45; light < 1.25; light += 0.05)
    add(counts, (n >> 16) * light, ((n >> 8) & 255) * light, (n & 255) * light);
  return learn(counts, null);
}

/** Difference per channel (0..255) that says that something has come in front. */
const CHANGED = 24;
/** How far the hue may be from that of the middle: shares of red, green and blue. */
const SAME_HUE = 0.035;

/**
 * The cloth outside the scanned box, where its deep folds and bright creases often are: what has changed
 * since the picture without it, hangs together with the box and has about its hue. As offsets into the data.
 */
function rest(image: ImageData, before: ImageData, mean: number[]): number[] {
  const { data, width: w, height: h } = image;
  const total = Math.max(1, (mean[0] ?? 0) + (mean[1] ?? 0) + (mean[2] ?? 0));
  const { of } = patches(
    (i) => {
      const o = i * 4;
      const sum = Math.max(1, (data[o] ?? 0) + (data[o + 1] ?? 0) + (data[o + 2] ?? 0));
      let changed = false;
      for (let c = 0; c < 3; c++) {
        if (Math.abs((data[o + c] ?? 0) / sum - (mean[c] ?? 0) / total) > SAME_HUE) return false;
        changed ||= Math.abs((data[o + c] ?? 0) - (before.data[o + c] ?? 0)) > CHANGED;
      }
      return changed;
    },
    w,
    h,
  );
  const inBox = (i: number): boolean => {
    const [x, y] = [(i % w) / w, Math.floor(i / w) / h];
    return x >= BOX[0] && x < BOX[2] && y >= BOX[1] && y < BOX[3];
  };
  const cloth = new Set<number>();
  for (let i = 0; i < of.length; i++) if (inBox(i) && (of[i] ?? -1) >= 0) cloth.add(of[i] ?? -1);
  const out: number[] = [];
  for (let i = 0; i < of.length; i++) if (!inBox(i) && cloth.has(of[i] ?? -1)) out.push(i * 4);
  return out;
}

/**
 * From the cloth held up in the middle of `image`. `before` shows the person without it, so that colours
 * which are also theirs do not count. Also says how much of the person would disappear all the same.
 */
export function tableFromScan(
  image: ImageData,
  before: { image: ImageData; mask: Mask } | null,
): { table: Uint8Array<ArrayBuffer>; alike: number; colour: string } {
  const { data, width, height } = image;
  const cloth = new Float32Array(N ** 3);
  const mean = [0, 0, 0];
  let n = 0;
  for (let y = Math.floor(BOX[1] * height); y < BOX[3] * height; y++)
    for (let x = Math.floor(BOX[0] * width); x < BOX[2] * width; x++, n++) {
      const i = (y * width + x) * 4;
      add(cloth, data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0);
      for (let c = 0; c < 3; c++) mean[c] = (mean[c] ?? 0) + (data[i + c] ?? 0);
    }
  const colour = `#${mean
    .map((v) =>
      Math.round(v / n)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
  if (!before) return { table: learn(cloth, null), alike: 0, colour };
  const { mask } = before;
  const outside = rest(
    image,
    before.image,
    mean.map((v) => v / n),
  );
  // Together they count no more than the box, or the stripes in it would drown in the plain parts.
  const times = Math.min(1, n / Math.max(1, outside.length));
  for (const i of outside) add(cloth, data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0, times);
  const person = new Float32Array(N ** 3);
  const each = (use: (i: number) => void): void => {
    for (let i = 0; i < mask.data.length; i++) if ((mask.data[i] ?? 0) > 100) use(i * 4);
  };
  const px = before.image.data;
  each((i) => add(person, px[i] ?? 0, px[i + 1] ?? 0, px[i + 2] ?? 0));
  const table = learn(cloth, person);
  let alike = 0;
  // Tried out on the picture without the cloth. Whatever of the person would vanish, such as a shoulder,
  // takes its colours out of the table. The cloth can spare a few: it is one large patch
  // and gaps in it are filled. A wall of the cloth's colour may vanish; nobody would notice.
  const inBox = (t: Uint8Array): number => {
    const found = findCloth(image, t, 0.08);
    let hits = 0;
    for (let y = Math.floor(BOX[1] * height); y < BOX[3] * height; y++)
      for (let x = Math.floor(BOX[0] * width); x < BOX[2] * width; x++) if (found.data[y * width + x]) hits++;
    return hits / n;
  };
  const enough = inBox(table) * 0.99;
  for (let round = 0; round < 4; round++) {
    const kept = table.slice();
    const found = findCloth(before.image, table, 0.1);
    let all = 0;
    let hidden = 0;
    each((i) => {
      all++;
      if (found.data[i / 4]) hidden++;
    });
    alike = hidden / Math.max(1, all);
    const total = found.data.reduce((sum, v) => sum + (v ? 1 : 0), 0);
    if (alike > TOO_ALIKE || !total || total > TOO_ALIKE * found.data.length) break;
    for (let k = 0, o = 0; k < found.data.length; k++, o += 4) {
      if (!found.data[k]) continue;
      table[cell(px[o] ?? 0, px[o + 1] ?? 0, px[o + 2] ?? 0)] = 0;
    }
    // A white shirt under a white towel: hiding the towel comes first.
    if (inBox(table) < enough) {
      table.set(kept);
      break;
    }
  }
  return { table, alike, colour };
}

/**
 * Where the cloth is. Works on whole patches rather than single pixels, which is what keeps eyes and
 * shiny hair when the cloth is white. `tolerance`: 0.03 (strict) to 0.16.
 */
export function findCloth(image: ImageData, table: Uint8Array, tolerance: number): MaskImage {
  const { data: px, width: w, height: h } = image;
  const least = 255 * Math.max(0.06, 0.62 - 3 * tolerance);
  const raw = new Uint8Array(w * h);
  for (let i = 0, o = 0; i < raw.length; i++, o += 4)
    raw[i] = (table[cell(px[o] ?? 0, px[o + 1] ?? 0, px[o + 2] ?? 0)] ?? 0) > least ? 1 : 0;
  // A vote among the neighbours removes speckles and thin bridges between patches.
  const on = vote(raw, w, h, 5);
  const found = patches((i) => on[i] === 1, w, h);
  const data = new Uint8Array(w * h);
  let area = 0;
  for (let i = 0; i < data.length; i++)
    if ((found.sizes[found.of[i] ?? -1] ?? 0) > SMALLEST * data.length) {
      data[i] = 255;
      area++;
    }
  if (!area) return { data, width: w, height: h };
  const gaps = patches((i) => !data[i], w, h);
  for (let i = 0; i < data.length; i++) {
    const g = gaps.of[i] ?? -1;
    if (g >= 0 && !gaps.edge[g] && (gaps.sizes[g] ?? 0) < LARGEST_GAP * area) data[i] = 255;
  }
  return { data, width: w, height: h };
}

/** Tables are kept in the settings as text. */
export const packTable = (t: Uint8Array): string => btoa(String.fromCharCode(...t));
export function unpackTable(s: string): Uint8Array<ArrayBuffer> | null {
  try {
    const t = Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    return t.length === N ** 3 ? t : null;
  } catch {
    return null;
  }
}
