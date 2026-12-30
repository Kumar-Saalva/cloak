import { placesFor, oklab, type Guide } from './guide';

/** A prepared picture: a square with the subject cut out. */
export interface Portrait {
  /** Pixels along one side. */
  size: number;
  /** Alpha 255 on the subject, 254 on eyes, brows and mouth, 0 around it. */
  rgba: Uint8Array<ArrayBuffer>;
  /** Share of the square that is subject. */
  fill: number;
  /** Where it is in the square: left, top, right, bottom, as fractions. */
  box: [number, number, number, number];
  /** The face, if it has one: its middle, the top of the brow and the chin, as fractions of the square. */
  face?: Face;
}
export type Face = [x: number, brow: number, chin: number];
/** Alpha of what makes a face recognisable. */
export const FEATURE = 254;
/** Where a portrait goes on the grid. */
export interface Placed {
  portrait: Portrait;
  /** The middle of the subject's lower edge, in cells. */
  at: [x: number, y: number];
  /** The square's side in cells, or as large as the user if there is none. */
  side?: number;
  /** It is laid over the user's own cells, and these stay where they are: only the head changes. */
  own?: boolean;
}

/** Outside of the portrait hardly anything matters, but not nothing: cells there should still look calm. */
const RING = 0.02;

/** Size, share and place of the subject. */
export function measured(size: number, rgba: Uint8Array<ArrayBuffer>): Portrait {
  let n = 0;
  const box: Portrait['box'] = [size, size, 0, 0];
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      if (rgba[(y * size + x) * 4 + 3]! < 128) continue;
      n++;
      box[0] = Math.min(box[0], x);
      box[1] = Math.min(box[1], y);
      box[2] = Math.max(box[2], x + 1);
      box[3] = Math.max(box[3], y + 1);
    }
  if (!n) throw new Error('there is nothing in this picture');
  return { size, rgba, fill: n / size ** 2, box: box.map((v) => v / size) as Portrait['box'] };
}

/** The picture on a grid of `size` cells, with as many cells inside of it as the user has. */
export function guideOf(
  { portrait, at, side: given }: Placed,
  size: number,
  n: number,
  /** How much more eyes and mouth matter. */
  eyes = 1,
): Guide & { picture: Uint8Array<ArrayBuffer> } {
  const { size: from, rgba, fill, box } = portrait;
  const side = given ?? Math.sqrt(Math.max(1, n) / fill);
  const [left, top] = [at[0] - ((box[0] + box[2]) / 2) * side, at[1] - box[3] * side];
  const step = from / side;
  const pixels = new Uint8Array(size * size * 4);
  const shape = new Uint8Array(size * size);
  const weight = new Float32Array(size * size).fill(RING);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const sum = [0, 0, 0, 0];
      let features = 0;
      const [x0, y0] = [Math.floor((x - left) * step), Math.floor((y - top) * step)];
      // At least the pixel that the cell begins in.
      const [x1, y1] = [
        Math.max(x0 + 1, Math.ceil((x + 1 - left) * step)),
        Math.max(y0 + 1, Math.ceil((y + 1 - top) * step)),
      ];
      const all = (x1 - x0) * (y1 - y0);
      // The average over the cell, of what is subject.
      for (let py = Math.max(0, y0); py < Math.min(from, y1); py++)
        for (let px = Math.max(0, x0); px < Math.min(from, x1); px++) {
          const i = (py * from + px) * 4;
          if (rgba[i + 3]! < 128) continue;
          for (let c = 0; c < 3; c++) sum[c]! += rgba[i + c]!;
          sum[3]!++;
          if (rgba[i + 3] === FEATURE) features++;
        }
      const cell = y * size + x;
      if (!sum[3]) continue;
      for (let c = 0; c < 3; c++) pixels[cell * 4 + c] = sum[c]! / sum[3];
      pixels[cell * 4 + 3] = 255;
      if (sum[3] * 2 < all) continue;
      shape[cell] = 1;
      weight[cell] = 1 + ((eyes - 1) * features) / sum[3];
    }
  return {
    colours: oklab(pixels),
    weight,
    picture: pixels,
    ...placesFor(shape, size),
  };
}
