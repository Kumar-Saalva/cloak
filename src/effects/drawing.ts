import { curve, lengthOf, Pen, steadied, type InkSpot, type SeenHand, type Spot } from './pen';
import { recognise, type Shape } from './shapes';

export interface Line {
  points: InkSpot[];
  colour: string;
  /** In heights of the picture. */
  width: number;
}
/** How to write, from the settings of the effect. */
export interface PenStyle {
  colour: string;
  width: number;
  /** Quick strokes get thinner. */
  bySpeed: boolean;
  /** Thumb and index finger write while they touch. */
  pinch: boolean;
  /** Rough shapes become clean ones. */
  tidy: boolean;
  /** A circle opens the portal instead of staying. */
  portal: boolean;
  /** Turn the drawing round for others when the user pauses. */
  readable: boolean;
}

/** Enough for several pages of writing. The oldest lines go first. */
const MOST_POINTS = 20_000;
/** Without writing for this long, the drawing is turned round for others. */
export const PAUSE_S = 2;
/** For how many clear-outs undo works. */
const KEPT = 5;

/**
 * What the user has written in the air. It is kept as points, apart from any camera or picture, so it
 * survives a camera restart and can be taken back line by line.
 */
export class Drawing {
  lines: readonly Line[] = [];
  /** The line being written. */
  live: Line | null = null;
  /** Goes up when finished lines change in any other way than by a new one at the end. */
  version = 0;
  /** When the user last wrote, in seconds. */
  wroteAt = -Infinity;
  /** Whether others see it the right way round, which is mirrored for the one who writes. */
  turned = false;
  private readonly pen = new Pen();
  private style: PenStyle | null = null;
  private cleared: (readonly Line[])[] = [];
  private seenAt = -Infinity;

  constructor(
    private readonly onTurn: () => void = () => undefined,
    private readonly onCircle: (circle: Shape) => void = () => undefined,
  ) {}

  /** The hands as the model saw them in the frame of time `t`, in seconds. */
  write(hands: SeenHand[], aspect: number, t: number, style: PenStyle): void {
    // The model's first answer can take a second. By then the finger is elsewhere, and it would cut the line.
    if (t < this.seenAt) return;
    this.seenAt = t;
    if (this.style && this.style.pinch !== style.pinch) this.finish(this.pen.end());
    this.style = style;
    const ended = this.pen.next(hands, aspect, t, style.pinch);
    if (ended) this.finish(ended);
    if (this.pen.down) this.wroteAt = t;
    const now = this.pen.now;
    this.live = now.length > 1 ? this.ink(now, style) : null;
    this.pause(t);
  }

  /** After a pause the drawing turns round, and back as soon as a finger writes. */
  private pause(t: number): void {
    const { style, lines, pen } = this;
    const turned = !!style?.readable && lines.length > 0 && !pen.down && t - this.wroteAt > PAUSE_S;
    if (turned === this.turned) return;
    this.turned = turned;
    this.onTurn();
  }

  /** Takes back the last line, or the last clearing. */
  undo(): boolean {
    this.lift();
    const { lines } = this;
    const before = lines.length ? lines.slice(0, -1) : this.cleared.pop();
    if (!before) return false;
    this.replace(before);
    return true;
  }

  clear(): void {
    this.lift();
    if (!this.lines.length) return;
    this.cleared = [...this.cleared.slice(1 - KEPT), this.lines];
    this.replace([]);
  }

  /** For a new drawing. Nothing is left to take back. */
  restart(): void {
    this.lift();
    this.cleared = [];
    this.replace([]);
    this.wroteAt = this.seenAt = -Infinity;
    this.pause(0);
  }

  /** Keeps what has been written of the current line. */
  private lift(): void {
    this.finish(this.pen.end());
    this.live = null;
  }

  private replace(lines: readonly Line[]): void {
    this.lines = lines;
    this.version++;
  }

  private finish(samples: ReturnType<Pen['end']>): void {
    const { style } = this;
    if (!samples || !style) return;
    const line = this.ink(samples, style);
    const shape = style.tidy || style.portal ? recognise(line.points) : null;
    if (style.portal && shape?.name === 'circle') return this.onCircle(shape);
    if (style.tidy && shape) line.points = outlined(shape.points);
    this.lines = [...this.lines, line];
    let points = this.lines.reduce((n, l) => n + l.points.length, 0);
    if (points <= MOST_POINTS) return;
    let first = 0;
    while (points > MOST_POINTS && first < this.lines.length - 1)
      points -= this.lines[first++]?.points.length ?? 0;
    this.replace(this.lines.slice(first));
  }

  private ink(samples: readonly (Spot & { t: number })[], style: PenStyle): Line {
    return { points: curve(steadied(samples, style.bySpeed)), colour: style.colour, width: style.width };
  }
}

/** Long sides need no points in between. */
const outlined = (points: readonly Spot[]): InkSpot[] =>
  points
    .filter((p, i) => i === 0 || lengthOf([points[i - 1] as Spot, p]) > 1e-4)
    .map(({ x, y }) => ({ x, y, w: 1 }));

/** Lines of one colour, as the pieces for the graphics chip: both ends, and the width at each. */
export function pieces(lines: readonly Line[]): Float32Array {
  const PER_PIECE = 6;
  const FLOATS = 6;
  const n = lines.reduce((s, l) => s + Math.max(0, l.points.length - 1), 0);
  const out = new Float32Array(n * PER_PIECE * FLOATS);
  let o = 0;
  for (const { points, width } of lines)
    for (let i = 1; i < points.length; i++) {
      const [a, b] = [points[i - 1], points[i]] as [InkSpot, InkSpot];
      for (let corner = 0; corner < PER_PIECE; corner++) {
        out.set([a.x, a.y, b.x, b.y, a.w * width, b.w * width], o);
        o += FLOATS;
      }
    }
  return out;
}

/** Neighbouring lines of the same colour can be drawn in one go. */
export function batches(lines: readonly Line[]): Line[][] {
  const out: Line[][] = [];
  for (const line of lines) {
    const last = out.at(-1);
    if (last?.[0]?.colour === line.colour) last.push(line);
    else out.push([line]);
  }
  return out;
}

/** From the left to the right end of all lines, half way. */
export function middleOf(lines: readonly Line[]): number {
  let [left, right] = [Infinity, -Infinity];
  for (const { points } of lines)
    for (const { x } of points) {
      left = Math.min(left, x);
      right = Math.max(right, x);
    }
  return left <= right ? (left + right) / 2 : 0;
}
