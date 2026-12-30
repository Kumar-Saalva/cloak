import type { Levels } from './look';

/** Steps of lightness. */
export const STEPS = 256;
/**
 * When so many of the user's cells are closer together than the first, they are nearly all one shade. Farther than
 * the second: no longer. A black hoodie has 0.01 to 0.16, usual clothes 0.3.
 */
const MOST = 0.6;
const NARROW = 0.18;
const WIDE = 0.23;
/** What the equalised version makes of the darkest and of the brightest cell. */
const [LOW, HIGH] = [0.12, 0.95];
/** How much of it is in the result. */
const HALF = 0.5;
const STRONG = 0.85;
/** How slowly the curve follows the user's light. */
const FOLLOW_S = 0.7;

/**
 * One brightness curve for all of the user's cells, for clothes that leave only dark or only bright ones. The order
 * from dark to bright stays.
 */
export class Leveller {
  private shares: Float32Array | null = null;
  private narrow = false;
  private power = 0;
  /** For each step of lightness the new one, 0..1. Null = as they are. */
  curve: Float32Array<ArrayBuffer> | null = null;
  /** Auto has found that the user needs it. */
  get helping(): boolean {
    return this.power > 0 && this.narrow;
  }

  /** `colours` in OKLab, `n` = how many cells the user has. */
  next(colours: Float32Array, person: Uint8Array, n: number, levels: Levels, dt: number): void {
    if (!n) return;
    const now = new Float32Array(STEPS);
    for (let s = 0; s < person.length; s++)
      if (person[s])
        now[Math.min(STEPS - 1, Math.max(0, Math.round(colours[3 * s]! * (STEPS - 1))))]! += 1 / n;
    const first = !this.shares;
    const k = first ? 1 : 1 - Math.exp(-dt / FOLLOW_S);
    this.shares ??= now;
    for (let i = 0; i < STEPS; i++) this.shares[i]! += (now[i]! - this.shares[i]!) * k;

    const below = new Float32Array(STEPS);
    let sum = 0;
    for (let i = 0; i < STEPS; i++) {
      const before = sum;
      sum += this.shares[i]!;
      // The middle of each step, so that the curve has no jumps where there are no cells.
      below[i] = (before + sum) / 2;
    }
    this.narrow = rangeOf(this.shares) < (this.narrow ? WIDE : NARROW);
    const wanted = levels === 'strong' ? STRONG : levels === 'auto' && this.narrow ? HALF : 0;
    this.power = first ? wanted : this.power + (wanted - this.power) * k;
    if (Math.abs(this.power - wanted) < 0.005) this.power = wanted;
    this.curve = this.power
      ? below.map((b, i) => {
          const l = i / (STEPS - 1);
          return l + (LOW + (HIGH - LOW) * Math.min(1, b) - l) * this.power;
        })
      : null;
  }

  /** Applies the curve to colours in place. */
  apply(colours: Float32Array): void {
    const { curve } = this;
    if (!curve) return;
    for (let i = 0; i < colours.length; i += 3) colours[i] = at(curve, colours[i]!);
  }
}
/** The shortest range of lightness that holds most cells. */
function rangeOf(shares: Float32Array): number {
  let least = STEPS;
  let held = 0;
  let from = 0;
  for (let to = 0; to < STEPS; to++) {
    held += shares[to]!;
    while (held - shares[from]! >= MOST) held -= shares[from++]!;
    if (held >= MOST) least = Math.min(least, to - from);
  }
  return least / (STEPS - 1);
}
/** Between two steps, as the graphics chip reads it. */
function at(curve: Float32Array, l: number): number {
  const v = Math.min(1, Math.max(0, l)) * (STEPS - 1);
  const i = Math.min(STEPS - 2, Math.floor(v));
  return curve[i]! + (curve[i + 1]! - curve[i]!) * (v - i);
}
