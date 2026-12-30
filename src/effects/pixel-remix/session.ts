import { inRangeOf, oklab, type Guide } from './guide';
import { guideOf, type Placed } from './portrait';
import { Leveller } from './levels';
import type { Levels } from './look';
import { firstCells, RemixSolver } from './solver';

/** One frame for the solver. */
export interface RemixAsk {
  /** Which effect asks: each has a user of its own. */
  key: number;
  /** Cells along one side of the grid. */
  size: number;
  /** The user on that grid: colour, and alpha 255 where a cell is part of them. */
  cells: Uint8Array<ArrayBuffer>;
  /** A new picture, or the same one at another place. Null = as before. */
  place: Placed | null;
  /** Start over, rather than go on from the last answer. */
  fresh: boolean;
  /** How much a cell resists being moved far. */
  nearness: number;
  /** For improving the answer while it is not settled, in milliseconds. */
  ms: number;
  /** Whether to improve a settled answer. */
  polish: boolean;
  /** Help for clothes that are all dark or all bright. */
  levels: Levels;
  /** Eyes and mouth matter twice as much. */
  eyes: boolean;
}
export interface RemixAnswer {
  /** For each cell of the portrait which of the user's cells is shown there, or UNUSED. */
  from: Uint16Array<ArrayBuffer>;
  /** How many cells had to get another partner, and how many swapped theirs for a better one. */
  changed: number;
  swapped: number;
  settled: boolean;
  /** The brightness curve for the user's cells, 0..1 for each step of lightness. Null = as they are. */
  curve: Float32Array<ArrayBuffer> | null;
  /** That is because their clothes leave only dark or only bright cells. */
  helping: boolean;
  /** The picture on the grid, four bytes per cell, when it is a new one. */
  picture: Uint8Array<ArrayBuffer> | null;
  /** Milliseconds of work. */
  took: number;
}
export const UNUSED = 0xffff;

const TRIES = 20_000;
const EYES = 2;
/** Swaps start at up to half of the grid apart, and get 1 % shorter with every round. */
const SHORTER = 0.99;
const SHORTEST = 2;
const ROUNDS = Math.ceil(Math.log(1 / 24) / Math.log(SHORTER));
/** Once settled: the longest swaps in turn, as parts of the grid, and what one has to gain, against flicker. */
const REACH = [1 / 2, 1 / 4, 1 / 8, 1 / 16];
const LEAST = 0.004;
/** The user's light changes slowly, so the picture is fitted to it only now and then. */
const FIT_EVERY = 15;
/** When the user has so much more or less cells for so long, the portrait takes on a new size, over so long. */
const OTHER_SIZE = 0.15;
const PATIENCE_MS = 1000;
const EASE_MS = 500;
/** When so many cells changed at once, such as after the user was away, the answer is improved from here on. */
const MANY = 0.3;
const AGAIN = Math.round(ROUNDS / 2);

/** Goes from frame to frame with one user and one picture. */
export class RemixSession {
  private solver: RemixSolver | null = null;
  private guide: Guide | null = null;
  private fitted: Float32Array | null = null;
  private round = 0;
  private frames = 0;
  private place: Placed | null = null;
  /** For how many cells the portrait was made. */
  private sized = 0;
  /** Since when the user has clearly more or less than that. */
  private since: number | null = null;
  private last = 0;
  /** How many cells the user has on average lately, since that goes up and down as they move. */
  private usual = 0;
  private eyes = false;
  private picture: Uint8Array<ArrayBuffer> | null = null;
  private readonly leveller = new Leveller();

  constructor(private readonly now: () => number = () => performance.now()) {}

  next(ask: RemixAsk): RemixAnswer {
    const start = this.now();
    const { size, cells } = ask;
    const count = size * size;
    if (cells.length !== count * 4) throw new Error('the grid has another size');
    let { solver } = this;
    let fresh = ask.fresh;
    if (solver?.size !== size) {
      solver = this.solver = new RemixSolver(size);
      this.guide = null;
      fresh = true;
    }
    // The user moved the slider: what is far from its place may go back, or the other way round.
    if (solver.nearness !== ask.nearness) this.round = Math.min(this.round, AGAIN);
    solver.nearness = ask.nearness;
    const dt = Math.max(0, start - this.last) / 1000;
    const person = new Uint8Array(count);
    let n = 0;
    for (let i = 0; i < count; i++)
      if (cells[i * 4 + 3]! > 127) {
        person[i] = 1;
        n++;
      }
    if (ask.place) {
      this.place = ask.place;
      this.eyes = ask.eyes;
      this.resize(size, n);
      this.since = null;
      this.usual = n;
    } else if (ask.eyes !== this.eyes) {
      this.eyes = ask.eyes;
      this.resize(size, this.sized);
      this.round = Math.min(this.round, AGAIN);
    } else if (!fresh && !this.place?.own) this.ease(start, size, n);
    this.last = start;
    const { guide } = this;
    if (!guide) throw new Error('no picture to arrange');
    const colours = oklab(cells);
    this.leveller.next(colours, person, n, ask.levels, dt);
    this.leveller.apply(colours);
    const own = this.place?.own ? person : undefined;
    if (fresh || !this.fitted || this.frames++ % FIT_EVERY === 0)
      this.fitted = inRangeOf(guide, colours, person, n, own);
    solver.setInputs(colours, this.fitted, guide.weight);
    const portrait = own ?? firstCells(guide.order, n, count);
    let changed: number;
    if (fresh) {
      this.round = 0;
      changed = solver.seed(person, portrait);
    } else {
      changed = solver.update(person, portrait);
      if (changed > n * MANY) this.round = Math.min(this.round, AGAIN);
    }

    let swapped = 0;
    if (this.round < ROUNDS)
      do {
        const reach = Math.max(SHORTEST, Math.round((size / 2) * SHORTER ** this.round));
        swapped += solver.refine(TRIES, reach);
      } while (++this.round < ROUNDS && this.now() - start < ask.ms);
    else if (ask.polish)
      swapped = solver.refine(
        TRIES,
        Math.max(1, Math.round(size * REACH[this.frames % REACH.length]!)),
        LEAST,
      );
    const { picture } = this;
    this.picture = null;
    return {
      // -1 becomes UNUSED.
      from: Uint16Array.from(solver.from),
      changed,
      swapped,
      settled: this.round >= ROUNDS,
      curve: this.leveller.curve?.slice() ?? null,
      helping: this.leveller.helping,
      picture,
      took: this.now() - start,
    };
  }
  private resize(size: number, n: number): void {
    if (!this.place) return;
    this.sized = n;
    const guide = guideOf(this.place, size, n, this.eyes ? EYES : 1);
    this.guide = guide;
    this.picture = guide.picture;
    this.fitted = null;
  }

  private ease(now: number, size: number, n: number): void {
    this.usual += (n - this.usual) * (1 - Math.exp(-(now - this.last) / PATIENCE_MS));
    const other = Math.abs(this.usual / Math.max(1, this.sized) - 1);
    if (this.since === null) {
      if (other > OTHER_SIZE) this.since = now;
      return;
    }
    const late = now - this.since - PATIENCE_MS;
    // It passed by itself, such as an arm that went up and down again.
    if (late < 0) {
      if (other <= OTHER_SIZE) this.since = null;
      return;
    }
    const left = Math.max(0, EASE_MS - Math.max(0, this.last - this.since - PATIENCE_MS));
    const step = left ? Math.min(1, (now - Math.max(this.last, this.since + PATIENCE_MS)) / left) : 1;
    this.resize(size, Math.round(this.sized + (this.usual - this.sized) * step));
    if (step === 1) this.since = null;
  }
}
