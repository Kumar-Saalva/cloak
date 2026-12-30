import { UNUSED } from './session';

/** A cell that changes its partner fades from one to the other. */
const FADE_S = 0.1;

/** Which source cell each cell of the portrait shows, and showed before, as the shader reads it. */
export class Links {
  /** Two bytes for the source now, two for the one before. All 255 = none. */
  readonly pixels: Uint8Array;
  /** How far each cell has changed over. */
  readonly blend: Uint8Array;
  private readonly age: Float32Array;
  /** The source of each cell of the portrait. */
  readonly now: Uint16Array;
  private fading = false;
  /** Whether the pixels changed since they were last taken. */
  changed = true;

  constructor(count: number) {
    this.pixels = new Uint8Array(count * 4).fill(255);
    this.blend = new Uint8Array(count).fill(255);
    this.age = new Float32Array(count).fill(FADE_S);
    this.now = new Uint16Array(count).fill(UNUSED);
  }

  /** A new answer of the solver. Returns how many cells have another partner. */
  set(from: Uint16Array, sudden = false): number {
    let n = 0;
    for (let d = 0; d < from.length; d++) {
      const s = from[d]!;
      if (s === this.now[d]) continue;
      n++;
      const i = d * 4;
      // In the middle of a change: it goes on from the partner that shows more.
      if (this.age[d]! >= FADE_S / 2) this.pixels.copyWithin(i + 2, i, i + 2);
      this.pixels[i] = s & 255;
      this.pixels[i + 1] = s >> 8;
      this.now[d] = s;
      this.age[d] = sudden ? FADE_S : 0;
    }
    if (n) this.changed = this.fading = true;
    return n;
  }

  /** Returns whether `blend` changed. */
  pass(dt: number): boolean {
    if (!this.fading) return false;
    this.fading = false;
    for (let d = 0; d < this.age.length; d++) {
      const age = (this.age[d] = Math.min(FADE_S, this.age[d]! + dt));
      this.blend[d] = (255 * age) / FADE_S;
      if (age < FADE_S) this.fading = true;
    }
    return true;
  }
}
