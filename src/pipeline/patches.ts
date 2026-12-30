import type { MaskImage } from '../shared/ml-protocol';

/** Numbers each connected patch where `on` holds; returns the patch of each pixel, and per
 * patch its size and whether it touches the edge. */
export function patches(
  on: (i: number) => boolean,
  w: number,
  h: number,
): { of: Int32Array; sizes: number[]; edge: boolean[] } {
  const of = new Int32Array(w * h).fill(-1);
  const sizes: number[] = [];
  const edge: boolean[] = [];
  // Plain arithmetic without small arrays: this runs several times per video frame.
  const stack = new Int32Array(w * h);
  let top = 0;
  for (let start = 0; start < of.length; start++) {
    if (of[start] !== -1 || !on(start)) continue;
    const id = sizes.length;
    let size = 0;
    let touches = false;
    const visit = (j: number): void => {
      if (of[j] !== -1 || !on(j)) return;
      of[j] = id;
      stack[top++] = j;
    };
    visit(start);
    while (top) {
      const i = stack[--top] ?? 0;
      size++;
      const x = i % w;
      if (x) visit(i - 1);
      if (x < w - 1) visit(i + 1);
      if (i >= w) visit(i - w);
      if (i < of.length - w) visit(i + w);
      if (!x || x === w - 1 || i < w || i >= of.length - w) touches = true;
    }
    sizes.push(size);
    edge.push(touches);
  }
  return { of, sizes, edge };
}

/** The mask, grown by `by` pixels to all sides. */
export function grow({ data, width: w, height: h }: MaskImage, by: number): Uint8Array {
  let from: Uint8Array = data;
  for (const [step, length] of [
    [1, w],
    [w, h],
  ] as const) {
    const to = new Uint8Array(w * h);
    for (let i = 0; i < to.length; i++) {
      if (!from[i]) continue;
      const at = Math.floor(i / step) % length;
      for (let k = Math.max(0, at - by); k <= Math.min(length - 1, at + by); k++)
        to[i + (k - at) * step] = 255;
    }
    from = to;
  }
  return from;
}

/** 1 where at least `least` of the 3x3 pixels around are 1: removes speckles and thin bridges. */
export function vote(of: Uint8Array, w: number, h: number, least: number): Uint8Array {
  const on = new Uint8Array(w * h);
  const column = (i: number): number => (of[i - w] ?? 0) + (of[i] ?? 0) + (of[i + w] ?? 0);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    let a = column(row);
    let b = column(row + 1);
    for (let i = row + 1; i < row + w - 1; i++) {
      const c = column(i + 1);
      if (a + b + c >= least) on[i] = 1;
      a = b;
      b = c;
    }
  }
  return on;
}
