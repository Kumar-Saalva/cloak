/** The picture that the user's cells are arranged into, on the solver's grid. */
export interface Guide {
  /** OKLab, three numbers per cell. */
  colours: Float32Array<ArrayBuffer>;
  /** How much each cell matters. */
  weight: Float32Array<ArrayBuffer>;
  /** Every cell of the grid: those of the portrait first, from its middle to its edge, then the nearest others. */
  order: Uint16Array<ArrayBuffer>;
  /** How many of them are the portrait. */
  cells: number;
}

const LINEAR = Float32Array.from({ length: 256 }, (_, i) => {
  const v = i / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
});

/** OKLab (Björn Ottosson, public domain) of pixels with four bytes each. */
export function oklab(rgba: Uint8Array | Uint8ClampedArray): Float32Array<ArrayBuffer> {
  const n = rgba.length / 4;
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const r = LINEAR[rgba[i * 4]!]!;
    const g = LINEAR[rgba[i * 4 + 1]!]!;
    const b = LINEAR[rgba[i * 4 + 2]!]!;
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    out[i * 3] = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
    out[i * 3 + 1] = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
    out[i * 3 + 2] = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  }
  return out;
}

/** All cells by how far they are from the outline of `shape`: deepest inside first, farthest outside last. */
export function placesFor(
  shape: Uint8Array,
  size: number,
): { order: Uint16Array<ArrayBuffer>; cells: number } {
  const inside = (x: number, y: number): boolean =>
    x >= 0 && y >= 0 && x < size && y < size && shape[y * size + x]! > 0;
  // Cells next to the other kind. Outside of the grid counts as outside of the shape.
  const edges = { in: [] as [number, number][], out: [] as [number, number][] };
  let cells = 0;
  let middle = [0, 0];
  for (let y = -1; y <= size; y++)
    for (let x = -1; x <= size; x++) {
      const here = inside(x, y);
      if (here) {
        cells++;
        middle = [middle[0]! + x, middle[1]! + y];
      }
      if ([inside(x - 1, y), inside(x + 1, y), inside(x, y - 1), inside(x, y + 1)].some((v) => v !== here))
        edges[here ? 'in' : 'out'].push([x, y]);
    }
  middle = middle.map((v) => v / Math.max(1, cells));
  const nearest = (x: number, y: number, to: [number, number][]): number => {
    let least = Infinity;
    for (const [ex, ey] of to) least = Math.min(least, (x - ex) ** 2 + (y - ey) ** 2);
    return Math.sqrt(least);
  };
  const place = Float64Array.from({ length: size * size }, (_, i) => {
    const [x, y] = [i % size, Math.floor(i / size)];
    // The distance from the middle only decides between cells that are equally far from the outline.
    const tie = Math.hypot(x - middle[0]!, y - middle[1]!) * 1e-4;
    if (!cells) return tie;
    return (inside(x, y) ? -nearest(x, y, edges.out) : nearest(x, y, edges.in)) + tie;
  });
  const order = Uint16Array.from({ length: size * size }, (_, i) => i).sort((a, b) => place[a]! - place[b]!);
  return { order, cells };
}

/**
 * The picture in the user's own range: its lightness gets the same distribution as that of their cells, and its
 * colours are made weaker if theirs are. Only the guide changes, never the user's pixels. `n` = how many cells
 * the user has.
 */
export function inRangeOf(
  guide: Guide,
  colours: Float32Array,
  person: Uint8Array,
  n: number,
  /** The places in use, if they are not the first ones of the guide's order. */
  own?: Uint8Array,
): Float32Array<ArrayBuffer> {
  const out = guide.colours.slice();
  const used = own ? guide.order.filter((d) => own[d]) : guide.order;
  const shown = own ? used.length : Math.min(n, guide.cells || n);
  if (!n || !shown) return out;
  const theirs = new Float32Array(n);
  let vivid = 0;
  for (let s = 0, i = 0; s < person.length; s++) {
    if (!person[s]) continue;
    theirs[i++] = colours[3 * s]!;
    vivid += colours[3 * s + 1]! ** 2 + colours[3 * s + 2]! ** 2;
  }
  theirs.sort();
  const places = used.slice(0, shown).sort((a, b) => guide.colours[3 * a]! - guide.colours[3 * b]!);
  let wanted = 0;
  for (const d of places) wanted += guide.colours[3 * d + 1]! ** 2 + guide.colours[3 * d + 2]! ** 2;
  const pale = Math.min(1, Math.sqrt(vivid / n / Math.max(1e-9, wanted / shown)));
  places.forEach((d, i) => {
    out[3 * d] = theirs[Math.floor(((i + 0.5) * n) / shown)]!;
    out[3 * d + 1]! *= pale;
    out[3 * d + 2]! *= pale;
  });
  return out;
}
