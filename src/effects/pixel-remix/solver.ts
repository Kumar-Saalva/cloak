/**
 * Which of the user's cells is shown where. A grid of `size` x `size` cells lies on the user's body. Colours are
 * OKLab, three numbers per cell. Idea inspired by obamify (Spu7Nix, MIT), written for live video.
 *
 * After `seed` and `update` every source cell is used exactly once.
 */
export class RemixSolver {
  readonly count: number;
  /** For each destination cell the source cell shown there, or -1 where the portrait does not reach. */
  readonly from: Int32Array;
  /** The destination cells in use. */
  private cells = new Int32Array(0);
  private random: number;
  private colours: Float32Array = new Float32Array(0);
  private guide: Float32Array = new Float32Array(0);
  private weight: Float32Array = new Float32Array(0);

  constructor(
    readonly size: number,
    /** How much a cell resists being moved far. */
    public nearness = 0.3,
    seed = 12345,
  ) {
    this.count = size * size;
    this.from = new Int32Array(this.count).fill(-1);
    this.random = seed | 0 || 1;
  }

  private next(): number {
    let r = this.random;
    r ^= r << 13;
    r ^= r >>> 17;
    r ^= r << 5;
    this.random = r;
    return r >>> 0;
  }

  /** `colours`: the user's cells. `guide` and `weight`: the picture, and how much each cell of it matters. */
  setInputs(colours: Float32Array, guide: Float32Array, weight: Float32Array): void {
    this.colours = colours;
    this.guide = guide;
    this.weight = weight;
  }

  /** Difference in colour, where lightness counts double, and in place. */
  private cost(s: number, d: number): number {
    const { colours, guide, size } = this;
    const l = colours[3 * s]! - guide[3 * d]!;
    const a = colours[3 * s + 1]! - guide[3 * d + 1]!;
    const b = colours[3 * s + 2]! - guide[3 * d + 2]!;
    const x = ((s % size) - (d % size)) / size;
    const y = (((s / size) | 0) - ((d / size) | 0)) / size;
    const far = x * x + y * y;
    return this.weight[d]! * (2 * l * l + a * a + b * b) + this.nearness * far * far;
  }

  /** An answer at once: darkest to darkest, brightest to brightest. */
  seed(person: Uint8Array, portrait: Uint8Array): number {
    this.from.fill(-1);
    return this.update(person, portrait);
  }

  /** Keeps every pair that is still valid, and pairs only the cells that changed. Returns how many those were. */
  update(person: Uint8Array, portrait: Uint8Array): number {
    const { count, from, colours, guide } = this;
    const used = new Uint8Array(count);
    const empty: number[] = [];
    const free: number[] = [];
    const cells: number[] = [];
    for (let d = 0; d < count; d++) {
      if (!portrait[d]) {
        from[d] = -1;
        continue;
      }
      cells.push(d);
      const s = from[d]!;
      if (s >= 0 && person[s]) used[s] = 1;
      else {
        from[d] = -1;
        empty.push(d);
      }
    }
    for (let s = 0; s < count; s++) if (person[s] && !used[s]) free.push(s);
    if (empty.length !== free.length)
      throw new Error(`${empty.length} places for ${free.length} cells of the user`);
    empty.sort((p, q) => guide[3 * p]! - guide[3 * q]!);
    free.sort((p, q) => colours[3 * p]! - colours[3 * q]!);
    empty.forEach((d, i) => (from[d] = free[i]!));
    this.cells = Int32Array.from(cells);
    return empty.length;
  }

  /** Tries random swaps of cells at most `reach` apart, and keeps those that gain more than `least`. */
  refine(tries: number, reach: number, least = 0): number {
    const { size, from, cells } = this;
    const n = cells.length;
    const span = 2 * reach + 1;
    let swaps = 0;
    if (n < 2) return 0;
    for (let k = 0; k < tries; k++) {
      const a = cells[this.next() % n]!;
      const x = (a % size) + (this.next() % span) - reach;
      const y = ((a / size) | 0) + (this.next() % span) - reach;
      if (x < 0 || y < 0 || x >= size || y >= size) continue;
      const b = y * size + x;
      if (a === b || from[b]! < 0) continue;
      const p = from[a]!;
      const q = from[b]!;
      if (this.cost(p, a) + this.cost(q, b) - this.cost(q, a) - this.cost(p, b) > least) {
        from[a] = q;
        from[b] = p;
        swaps++;
      }
    }
    return swaps;
  }

  /** The lower, the more it looks like the picture. */
  total(): number {
    let sum = 0;
    for (const d of this.cells) sum += this.cost(this.from[d]!, d);
    return sum;
  }

  /** Whether each of the user's cells is used exactly once. */
  isComplete(person: Uint8Array): boolean {
    const seen = new Uint8Array(this.count);
    for (const d of this.cells) {
      const s = this.from[d]!;
      if (s < 0 || !person[s] || seen[s]) return false;
      seen[s] = 1;
    }
    return seen.every((v, s) => v === (person[s] ? 1 : 0));
  }
}

/** The first `n` cells of a fixed list, so that the portrait never reshuffles when `n` changes. */
export function firstCells(order: ArrayLike<number>, n: number, count: number): Uint8Array {
  if (n > order.length) throw new Error('the list of places is too short');
  const out = new Uint8Array(count);
  for (let i = 0; i < n; i++) out[order[i]!] = 1;
  return out;
}
