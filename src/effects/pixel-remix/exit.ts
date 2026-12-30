import type { Active } from '../runner';
import { FLY_S } from './flight';

const IDS = ['remix', 'remixhead'];

/** Keeps the effect going after it was switched off, until the pixels are home again. */
export class Exit {
  private on: string | null = null;
  private last: Active | null = null;
  private until = 0;

  constructor(private readonly now: () => number = () => performance.now()) {}

  /**
   * For the list of effects of every frame. `still`: nothing else takes the user's place now. `picture`: the one
   * that the user chose last, which is kept with the settings of the first of the two effects.
   */
  extend(all: Active[], still: boolean, picture?: unknown): void {
    const now = this.now();
    const active = all.find((e) => IDS.includes(e.id));
    if (active && typeof picture === 'string') active.params.picture ??= picture;
    if (active) {
      if (this.on && this.on !== active.id) this.until = 0;
      this.on = active.id;
      this.last = active;
      return;
    }
    // Twice as long, since cells between two pictures arrive before they go home.
    if (this.on) this.until = now + 2 * FLY_S * 1000;
    this.on = null;
    if (!still) this.until = 0;
    if (this.last && now < this.until)
      all.push({ ...this.last, params: { ...this.last.params, leaving: true } });
  }
}
