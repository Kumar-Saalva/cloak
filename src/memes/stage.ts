import type { FrameInput, Picture } from '../effects/types';
import type { Point } from '../shared/ml-protocol';
import type { MemeTrigger } from './match';

export const IN_S = 0.25;
export const HOLD_S = 2.5;
export const OUT_S = 0.4;
const LIFE_S = IN_S + HOLD_S + OUT_S;
export const MAX_COPIES = 6;
/** Rising emoji need longer than a sticker to cross the picture. */
const RISE_S = 3;
/** For a picture to load. */
const WAIT_S = 3;

interface Sticker {
  kind: 'sticker';
  trigger: string;
  image: string;
  born: number;
  /** When it was asked for: a picture that cannot be loaded must not wait forever. */
  asked: number;
  at: Point;
  height: number;
  turn: number;
}
interface Burst {
  kind: 'burst';
  trigger: string;
  text: string;
  born: number;
  asked: number;
  copies: { x: number; delay: number; height: number; drift: number; reach: number }[];
}
/** Where one picture is drawn in this frame. */
export interface Placed {
  at: Point;
  height: number;
  turn: number;
  alpha: number;
}

/** 0 to 1.15 and back to 1, with a last small swing. */
export function popScale(age: number): number {
  const k = Math.min(1, age / IN_S);
  if (k < 0.6) return 1.15 * Math.sin((k / 0.6) * (Math.PI / 2));
  const rest = (k - 0.6) / 0.4;
  return 1 + 0.15 * Math.cos(rest * Math.PI * 1.5) * (1 - rest);
}

/** The popups on screen. Time is in seconds. */
export class MemeStage {
  private readonly shown: (Sticker | Burst)[] = [];
  /** Middle of the top of the head, as fractions of the picture, or null when nobody is seen. */
  head: Point | null = null;

  constructor(private readonly random: () => number = Math.random) {}

  get busy(): boolean {
    return this.shown.length > 0;
  }

  /** Returns false if as many copies as allowed are on screen. */
  add(t: MemeTrigger, now: number): boolean {
    this.expire(now);
    if (this.shown.filter((s) => s.trigger === t.id).length >= MAX_COPIES) return false;
    const { random } = this;
    if (t.popup.type === 'emoji') {
      const n = 5 + Math.floor(random() * 8);
      this.shown.push({
        kind: 'burst',
        trigger: t.id,
        text: t.popup.text,
        born: now,
        asked: now,
        copies: Array.from({ length: n }, (_, i) => ({
          x: (i + 0.2 + 0.6 * random()) / n,
          delay: i ? random() * 0.8 : 0,
          height: 0.09 + 0.09 * random(),
          drift: (random() - 0.5) * 0.12,
          reach: 0.75 + 0.45 * random(),
        })),
      });
    } else {
      const height = 0.25 + 0.15 * random();
      this.shown.push({
        kind: 'sticker',
        trigger: t.id,
        image: t.popup.id,
        born: now,
        asked: now,
        height,
        at: this.place(height),
        turn: ((random() * 2 - 1) * 12 * Math.PI) / 180,
      });
    }
    return true;
  }

  /** A random spot, away from the face and from other stickers. */
  private place(height: number): Point {
    const half: Point = [(height / 2) * (9 / 16) + 0.02, height / 2 + 0.02];
    const others = this.shown.filter((s): s is Sticker => s.kind === 'sticker');
    let best: Point = [0.8, 0.3];
    let least = Infinity;
    for (let i = 0; i < 24; i++) {
      const at: Point = [
        half[0] + this.random() * (1 - 2 * half[0]),
        half[1] + this.random() * (1 - 2 * half[1]),
      ];
      const cost =
        20 * this.faceOverlap(at, height) +
        others.reduce((s, o) => s + overlap(at, height, o.at, [o.height * 0.5625, o.height]), 0);
      if (cost < least) [least, best] = [cost, at];
    }
    return best;
  }

  private faceOverlap(at: Point, height: number): number {
    // Without a person model running, faces are usually in the upper middle.
    const [x, y] = this.head ?? [0.5, 0.15];
    return overlap(at, height, [x, y + 0.17], [0.24, 0.4]);
  }

  private expire(now: number): void {
    for (let i = this.shown.length - 1; i >= 0; i--) {
      const s = this.shown[i] as Sticker | Burst;
      const life = s.kind === 'burst' ? RISE_S + 0.8 : LIFE_S;
      if (now - s.born > life || now - s.asked > life + WAIT_S) this.shown.splice(i, 1);
    }
  }

  static sticker(s: Pick<Sticker, 'at' | 'height' | 'turn'>, age: number): Placed {
    const out = Math.max(0, age - IN_S - HOLD_S) / OUT_S;
    const held = Math.max(0, age - IN_S);
    return {
      at: [s.at[0], s.at[1] + 0.008 * Math.sin(held * 3.2) - 0.1 * out * out],
      height: s.height * popScale(age),
      turn: s.turn + 0.05 * Math.sin(held * 4.4),
      alpha: Math.max(0, 1 - out),
    };
  }

  /** `now` must be the clock that `add` was given. */
  render(f: FrameInput, now: number): void {
    this.expire(now);
    for (const s of this.shown) {
      const p: Picture | null = f.picture(
        s.kind === 'burst' ? { kind: 'emoji', text: s.text } : { kind: 'image', id: s.image },
      );
      // The clock starts when there is something to show.
      if (!p) {
        s.born = now;
        continue;
      }
      if (s.kind === 'sticker') {
        const { at, height, turn, alpha } = MemeStage.sticker(s, now - s.born);
        f.sprite(p, at, height, turn, alpha);
        continue;
      }
      for (const c of s.copies) {
        const k = (now - s.born - c.delay) / (RISE_S - 0.2);
        if (k <= 0 || k >= 1) continue;
        const up = 1 - (1 - k) ** 1.7;
        const size = c.height * Math.min(1, k * 8);
        const at: Point = [c.x + c.drift * k + 0.012 * Math.sin(k * 14 + c.x * 20), 1.08 - c.reach * up];
        f.sprite(p, at, size, 0.22 * Math.sin(k * 9 + c.x * 30), Math.min(1, (1 - k) * 4));
      }
    }
  }
}

/** Shared area of two boxes given by their middle, as a share of the first. */
function overlap(a: Point, height: number, b: Point, size: Point): number {
  const w = height * 0.5625;
  const x = Math.min(a[0] + w / 2, b[0] + size[0] / 2) - Math.max(a[0] - w / 2, b[0] - size[0] / 2);
  const y = Math.min(a[1] + height / 2, b[1] + size[1] / 2) - Math.max(a[1] - height / 2, b[1] - size[1] / 2);
  return x > 0 && y > 0 ? (x * y) / (w * height) : 0;
}
