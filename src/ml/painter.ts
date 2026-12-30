/** The model sees the room at this size, whatever its shape. */
export const CANVAS = 512;
const SIZES = [512, 256, 128, 64, 32, 16, 8, 4];
/** Channels at each size. */
const wide = (size: number): number => Math.min(512, 32768 / size);

/** The steps of the model, in scripts/painter/engine.as. Pictures and weights are addresses in its memory. */
interface Engine {
  memory: WebAssembly.Memory;
  room(bytes: number): number;
  mix(from: number, to: number, n: number, channels: number, out: number, w: number): void;
  near(from: number, to: number, size: number, channels: number, w: number, bias: number): void;
  down(from: number, to: number, size: number, channels: number): void;
  up(from: number, to: number, size: number, channels: number): void;
  bend(at: number, n: number, channels: number, grain: number, plus: number): void;
  add(at: number, plus: number, n: number): void;
}
interface Mix {
  w: number;
  out: number;
}
interface Near {
  w: number;
  bias: number;
}

const half = (h: number): number => {
  const [e, f] = [(h >> 10) & 31, h & 1023];
  return (h & 0x8000 ? -1 : 1) * (e ? 2 ** (e - 15) * (1 + f / 1024) : 2 ** -24 * f);
};

/**
 * MI-GAN (Picsart AI Research, MIT): paints what is missing in a picture. The weights come in the order of
 * use, in 8 bits with a scale for each output. Needs 300 MB while it exists.
 */
export async function createPainter(
  wasm: BufferSource,
  weights: ArrayBuffer,
): Promise<(input: Float32Array) => Float32Array> {
  const { instance } = await WebAssembly.instantiate(wasm, {});
  const k = instance.exports as unknown as Engine;
  const floats = (at: number, n: number): Float32Array => new Float32Array(k.memory.buffer, at, n);
  const view = new DataView(weights);
  let at = 0;
  const numbers = (n: number): number => {
    const p = k.room(n * 4);
    const a = floats(p, n);
    for (let i = 0; i < n; i++, at += 2) a[i] = half(view.getUint16(at, true));
    return p;
  };
  const mix = (channels: number, wanted: number): Mix => {
    const out = Math.ceil(wanted / 8) * 8;
    const scale = Array.from({ length: out }, (_, i) => view.getFloat32(at + i * 4, true));
    at += out * 4;
    const w = k.room(channels * out * 4);
    const a = floats(w, channels * out);
    for (let i = 0, block = 0; block < out; block += 8)
      for (let c = 0; c < channels; c++)
        for (let j = 0; j < 8; j++) a[i++] = view.getInt8(at++) * scale[block + j]!;
    return { w, out };
  };
  const near = (channels: number): Near => ({ w: numbers(channels * 9), bias: numbers(channels) });
  const grain = (size: number): number => {
    if (size === 4) return 0;
    const scale = view.getFloat32(at, true);
    at += 4;
    const p = k.room(size * size * 4);
    const a = floats(p, size * size);
    for (let i = 0; i < a.length; i++) a[i] = view.getInt8(at++) * scale;
    return p;
  };

  const first = { mix: mix(4, 64), bias: numbers(64) };
  const inwards = SIZES.map((size) => {
    const c = wide(size);
    return {
      size,
      c,
      near1: near(c),
      mix1: mix(c, c),
      near2: near(c),
      mix2: mix(c, wide(Math.max(4, size / 2))),
      kept: 0,
    };
  });
  const outwards = [...inwards].reverse().map(({ size, c }) => {
    const from = size === 4 ? c : wide(size / 2);
    return {
      size,
      c,
      from,
      near1: near(from),
      mix1: mix(from, c),
      grain1: grain(size),
      near2: near(c),
      mix2: mix(c, c),
      grain2: grain(size),
      colour: { mix: mix(c, 3), bias: numbers(8) },
    };
  });
  if (at !== weights.byteLength) throw new Error('the painter does not fit its weights');

  const all = CANVAS * CANVAS;
  const [a, b, other] = [k.room(all * 512), k.room(all * 512), k.room(all * 256)];
  for (const s of inwards) s.kept = k.room(s.size * s.size * s.c * 4);
  const [c, d] = [k.room(all * 32), k.room(all * 32)];
  const shift = (p: number, n: number, bias: number, channels: number): void => {
    const [f, by] = [floats(p, n * channels), floats(bias, channels)];
    for (let i = 0; i < f.length; i++) f[i]! += by[i % channels]!;
  };

  return (input) => {
    floats(other, input.length).set(input);
    let [x, y] = [a, b];
    k.mix(other, x, all, 4, 64, first.mix.w);
    shift(x, all, first.bias, 64);
    k.bend(x, all, 64, 0, 0);
    for (const s of inwards) {
      const n = s.size * s.size;
      k.near(x, y, s.size, s.c, s.near1.w, s.near1.bias);
      k.mix(y, s.kept, n, s.c, s.c, s.mix1.w);
      k.bend(s.kept, n, s.c, 0, 0);
      k.near(s.kept, x, s.size, s.c, s.near2.w, s.near2.bias);
      const smaller = s.size > 4;
      if (smaller) {
        k.down(x, y, s.size, s.c);
        [x, y] = [y, x];
      }
      k.mix(x, y, smaller ? n / 4 : n, s.c, s.mix2.out, s.mix2.w);
      [x, y] = [y, x];
      k.bend(x, smaller ? n / 4 : n, s.mix2.out, 0, 0);
    }
    let [picture, next] = [c, d];
    for (const s of outwards) {
      const n = s.size * s.size;
      const larger = s.size > 4;
      const before = larger ? s.size / 2 : 4;
      k.near(x, y, before, s.from, s.near1.w, s.near1.bias);
      k.mix(y, x, before * before, s.from, s.c, s.mix1.w);
      if (larger) {
        k.up(x, y, before, s.c);
        [x, y] = [y, x];
      }
      k.bend(x, n, s.c, s.grain1, inwards.find((i) => i.size === s.size)!.kept);
      k.near(x, y, s.size, s.c, s.near2.w, s.near2.bias);
      k.mix(y, x, n, s.c, s.c, s.mix2.w);
      k.bend(x, n, s.c, s.grain2, 0);
      const to = larger ? other : picture;
      k.mix(x, to, n, s.c, 8, s.colour.mix.w);
      shift(to, n, s.colour.bias, 8);
      if (!larger) continue;
      k.up(picture, next, before, 8);
      [picture, next] = [next, picture];
      k.add(picture, other, n * 8);
    }
    return floats(picture, all * 8);
  };
}

/** Below this the wall was not seen well enough to be shown to the model. */
const SEEN = 230;
/** The user's own outline may have been learned right beside the gap, in pixels of the canvas. */
const MARGIN = 6;
/**
 * How the room is laid on the canvas: width and height. The rest of the canvas is filled with its mirror
 * image. Each is tried both ways round, because the model sometimes paints things that make no sense, and
 * seldom the same ones twice.
 */
const LAYOUTS = [
  [512, 512],
  [512, 288],
  [384, 216],
] as const;
/** Paintings are compared in a grid of this many places both ways. */
const GRID = 64;
/** Average difference of the paintings from their middle: up to the first they agree, from the second not. */
const AGREE = [6, 18] as const;

/** The middle one of some numbers. Sorts them. */
function middle(v: number[]): number {
  v.sort((a, b) => a - b);
  return (v[(v.length - 1) >> 1]! + v[v.length >> 1]!) / 2;
}

/** The colours of a painting in a grid, softened, so that only what the eye would notice counts. */
function rough(rgba: Uint8Array): Float32Array {
  let out = new Float32Array(GRID * GRID * 3);
  const each = CANVAS / GRID;
  for (let i = 0; i < CANVAS * CANVAS; i++) {
    const g = (Math.floor(i / CANVAS / each) * GRID + Math.floor((i % CANVAS) / each)) * 3;
    for (let c = 0; c < 3; c++) out[g + c]! += rgba[i * 4 + c]! / each ** 2;
  }
  const near = (v: number): number => Math.min(GRID - 1, Math.max(0, v));
  for (const [dx, dy] of [
    [1, 0],
    [0, 1],
    [1, 0],
    [0, 1],
  ] as const) {
    const soft = new Float32Array(out.length);
    for (let y = 0; y < GRID; y++)
      for (let x = 0; x < GRID; x++)
        for (let c = 0; c < 3; c++) {
          const at = (n: number): number => out[(near(y + n * dy) * GRID + near(x + n * dx)) * 3 + c]!;
          soft[(y * GRID + x) * 3 + c] = at(0) / 2 + (at(-1) + at(1)) / 4;
        }
    out = soft;
  }
  return out;
}

/**
 * One picture from several paintings of the same gap: the middle of them. Alpha tells how well they agree. Where
 * they do not, the model made something up, and the plain guess is closer to the real room.
 */
export function agreed(paintings: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const grids = paintings.map(rough);
  const trust = new Float32Array(GRID * GRID);
  for (let g = 0; g < trust.length; g++) {
    const middles = [0, 1, 2].map((c) => middle(grids.map((v) => v[g * 3 + c]!)));
    let off = 0;
    for (const v of grids) off += Math.max(...middles.map((m, c) => Math.abs(v[g * 3 + c]! - m)));
    const t = Math.min(1, Math.max(0, (off / grids.length - AGREE[0]) / (AGREE[1] - AGREE[0])));
    trust[g] = 1 - t * t * (3 - 2 * t);
  }
  const out = new Uint8Array(CANVAS * CANVAS * 4);
  const v = paintings.map(() => 0);
  for (let i = 0; i < CANVAS * CANVAS; i++) {
    for (let c = 0; c < 3; c++) {
      for (let p = 0; p < v.length; p++) v[p] = paintings[p]![i * 4 + c]!;
      out[i * 4 + c] = middle(v);
    }
    // Between the places of the grid it changes evenly.
    const place = (n: number): number => Math.min(GRID - 1, Math.max(0, ((n + 0.5) * GRID) / CANVAS - 0.5));
    const [x, y] = [place(i % CANVAS), place(Math.floor(i / CANVAS))];
    const [x0, y0] = [Math.min(GRID - 2, Math.floor(x)), Math.min(GRID - 2, Math.floor(y))];
    const row = (r: number): number =>
      trust[r * GRID + x0]! * (x0 + 1 - x) + trust[r * GRID + x0 + 1]! * (x - x0);
    out[i * 4 + 3] = Math.round(255 * (row(y0) * (y0 + 1 - y) + row(y0 + 1) * (y - y0)));
  }
  return out;
}

/** `room`: alpha is how well each place is known. Returns what was painted, with alpha 0 where not to use it. */
export function paint(
  run: (input: Float32Array) => Float32Array,
  room: Uint8Array<ArrayBuffer>,
): Uint8Array<ArrayBuffer> {
  const all = CANVAS * CANVAS;
  const gap = new Uint8Array(all);
  for (let y = 0; y < CANVAS; y++)
    for (let x = 0; x < CANVAS; x++) {
      if (room[(y * CANVAS + x) * 4 + 3]! >= SEEN) continue;
      for (let v = Math.max(0, y - MARGIN); v <= Math.min(CANVAS - 1, y + MARGIN); v += MARGIN / 2)
        gap.fill(1, v * CANVAS + Math.max(0, x - MARGIN), v * CANVAS + Math.min(CANVAS, x + MARGIN + 1));
    }
  // Canvases mix colours by their alpha, so what is seen through the gap never reaches its edge.
  const seen = new ImageData(CANVAS, CANVAS);
  for (let i = 0; i < all; i++)
    if (!gap[i]) seen.data.set([room[i * 4]!, room[i * 4 + 1]!, room[i * 4 + 2]!, 255], i * 4);
  const canvas = (): OffscreenCanvasRenderingContext2D => {
    const g = new OffscreenCanvas(CANVAS, CANVAS).getContext('2d', { willReadFrequently: true });
    if (!g) throw new Error('2D canvas unavailable');
    g.imageSmoothingQuality = 'high';
    return g;
  };
  const [from, laid, back] = [canvas(), canvas(), canvas()];
  from.putImageData(seen, 0, 0);

  const paintings: Uint8Array[] = [];
  const input = new Float32Array(all * 4);
  for (const [w, h] of LAYOUTS)
    for (const turned of [1, -1]) {
      const [left, top] = [(CANVAS - w) / 2, (CANVAS - h) / 2];
      laid.clearRect(0, 0, CANVAS, CANVAS);
      for (const column of [-1, 0, 1])
        for (const row of [-1, 0, 1]) {
          const [sx, sy] = [column ? -turned : turned, row ? -1 : 1];
          laid.setTransform(sx, 0, 0, sy, left + (column + 0.5) * w, top + (row + 0.5) * h);
          laid.drawImage(from.canvas, -w / 2, -h / 2, w, h);
        }
      laid.resetTransform();
      const { data } = laid.getImageData(0, 0, CANVAS, CANVAS);
      for (let i = 0; i < all; i++) {
        const known = data[i * 4 + 3] === 255;
        input[i * 4] = known ? 0.5 : -0.5;
        for (let c = 0; c < 3; c++) input[i * 4 + 1 + c] = known ? data[i * 4 + c]! / 127.5 - 1 : 0;
      }
      const made = run(input);
      for (let i = 0; i < all; i++) {
        for (let c = 0; c < 3; c++) data[i * 4 + c] = (made[i * 8 + c]! + 1) * 127.5;
        data[i * 4 + 3] = 255;
      }
      laid.putImageData(new ImageData(data, CANVAS, CANVAS), 0, 0);
      back.setTransform(turned, 0, 0, 1, turned < 0 ? CANVAS : 0, 0);
      back.drawImage(laid.canvas, left, top, w, h, 0, 0, CANVAS, CANVAS);
      back.resetTransform();
      const picture = new Uint8Array(back.getImageData(0, 0, CANVAS, CANVAS).data.buffer);
      // The model is only exact about what it was not shown. Everything else stays as it was seen.
      for (let i = 0; i < all; i++) if (!gap[i]) picture.set(room.subarray(i * 4, i * 4 + 3), i * 4);
      paintings.push(picture);
    }
  return agreed(paintings);
}
