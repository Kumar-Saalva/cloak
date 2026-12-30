import type { Plate } from '../gl/room';
import type { MaskImage, Point } from '../shared/ml-protocol';
import type { ColourFit } from './exposure';
import { patches, vote } from './patches';

const W = 256;
const H = 144;
/** Landmarks sit inside the hand, on its joints; the outline is about this much further out. */
const GROW = 1.12;
/** Added all round, as a fraction of the hand's size, for finger thickness. */
const FINGER = 0.07;
/**
 * The hand model loses quick, blurred hands, so between its answers each hand is followed from frame to
 * frame by its own pixels. That may carry a hand this long; without a clear match it is let go sooner.
 */
const FOLLOW_MS = 1500;
const KEEP_MS = 350;
const TRUST_MS = 400;
/** Earlier frames kept, to line up answers that arrive several frames late. */
const HISTORY = 12;

/** Furthest a hand can get from where it was expected in one frame, in pixels of the small picture. */
const REACH = 18;
/** Mean difference per channel (0..255) up to which the pixels still count as the same hand. */
const SAME = 34;
/** Per pixel off the expected place, so that a plain patch does not wander. */
const PULL = 0.12;
const SAMPLES = 220;

interface Place {
  /** When the frame was taken. */
  at: number;
  image: Uint8ClampedArray | null;
}
interface Hand {
  /** As last seen by the model. */
  points: Point[];
  /** How far the hand has moved since then, in pixels of the small picture. */
  moved: Point;
  /** Movement during the last frame, in the same pixels. */
  speed: Point;
  /** Where it was in recent frames: movement since `points`, by frame time. */
  path: { at: number; moved: Point }[];
  /** The last picture that surely shows the hand, and how far it had moved in it. */
  known: { image: Uint8ClampedArray; moved: Point } | null;
  seenAt: number;
  matchedAt: number;
}

const centre = (points: Point[]): Point => {
  const n = Math.max(1, points.length);
  return [points.reduce((s, p) => s + p[0], 0) / n, points.reduce((s, p) => s + p[1], 0) / n];
};
const at = (h: Hand): Point => {
  const [x, y] = centre(h.points);
  return [x + h.moved[0] / W, y + h.moved[1] / H];
};

/** Smallest convex outline around the points (monotone chain). */
export function convexHull(points: Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: Point, a: Point, b: Point): number =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: Point[]): Point[] => {
    const out: Point[] = [];
    for (const p of list) {
      for (;;) {
        const a = out.at(-2);
        const b = out.at(-1);
        if (!a || !b || cross(a, b, p) > 0) break;
        out.pop();
      }
      out.push(p);
    }
    return out.slice(0, -1);
  };
  return [...half(sorted), ...half(sorted.reverse())];
}

/** Points spread over the palm and along the fingers, which are the hand rather than what is behind it. */
function skin(points: Point[]): Point[] {
  const BONES = [
    ...[0, 1, 2, 3, 0, 5, 6, 7, 0, 9, 10, 11, 0, 13, 14, 15, 0, 17, 18, 19, 5, 9, 13],
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 9, 13, 17],
  ];
  const n = BONES.length / 2;
  const each = Math.ceil(SAMPLES / n);
  const out: Point[] = [];
  for (let b = 0; b < n; b++) {
    const from = points[BONES[b] ?? 0];
    const to = points[BONES[b + n] ?? 0];
    if (!from || !to) continue;
    for (let i = 0; i < each; i++) {
      const k = (i + 0.5) / each;
      out.push([(from[0] + (to[0] - from[0]) * k) * W, (from[1] + (to[1] - from[1]) * k) * H]);
    }
  }
  return out;
}

/** Turns hand landmarks, which arrive late and not for every frame, into a mask for each frame. */
export class HandMask {
  private hands: Hand[] = [];
  private frames: Place[] = [];
  private now = 0;
  private g: OffscreenCanvasRenderingContext2D | null = null;

  /** Call for every frame, before `outlines`. The image is 256x144 RGBA; null = nothing to follow by. */
  follow(image: Uint8ClampedArray | null, now: number): void {
    this.now = now;
    this.frames.push({ at: now, image });
    if (this.frames.length > HISTORY) this.frames.shift();
    for (const h of this.hands) {
      const found = this.match(h, image);
      if (found) h.matchedAt = now;
      // Lost: it probably carries on for a moment, but slows down.
      const step: Point = found ?? [h.speed[0] * 0.6, h.speed[1] * 0.6];
      h.moved = [h.moved[0] + step[0], h.moved[1] + step[1]];
      h.speed = step;
      h.path.push({ at: now, moved: h.moved });
      if (h.path.length > HISTORY) h.path.shift();
    }
    this.hands = this.hands.filter((h) => {
      const [x, y] = at(h);
      const inside = x > -0.1 && x < 1.1 && y > -0.1 && y < 1.1;
      return inside && now - h.seenAt < FOLLOW_MS && now - Math.max(h.seenAt, h.matchedAt) < KEEP_MS;
    });
  }

  /** `when` is when the frame the landmarks belong to was taken. */
  update(found: Point[][], when: number): void {
    const before = this.hands;
    const taken = new Set<Hand>();
    const next = found.map((points): Hand => {
      const [x, y] = centre(points);
      // The same hand if one that is being followed was there at that moment.
      const same = before.find((h) => {
        const then = h.path.find((p) => p.at >= when)?.moved ?? h.moved;
        const [hx, hy] = centre(h.points);
        return !taken.has(h) && Math.hypot(hx + then[0] / W - x, hy + then[1] / H - y) < 0.2;
      });
      const image = this.frames.find((f) => f.at === when)?.image;
      const hand: Hand = {
        points,
        moved: [0, 0],
        speed: same?.speed ?? [0, 0],
        path: [],
        known: image ? { image, moved: [0, 0] } : null,
        seenAt: when,
        matchedAt: when,
      };
      if (same) taken.add(same);
      // The answer is several frames old: follow the hand through the frames since.
      const later = this.frames.filter((f) => f.at > when);
      for (const f of later) {
        const step = this.match(hand, f.image);
        const known = same?.path.find((p) => p.at === f.at)?.moved;
        const start = same?.path.find((p) => p.at >= when)?.moved;
        if (step) {
          hand.moved = [hand.moved[0] + step[0], hand.moved[1] + step[1]];
          hand.speed = step;
          hand.matchedAt = f.at;
        } else if (known && start) hand.moved = [known[0] - start[0], known[1] - start[1]];
        hand.path.push({ at: f.at, moved: hand.moved });
      }
      return hand;
    });
    this.hands = [...next, ...before.filter((h) => !taken.has(h))];
  }

  /** How far the hand has moved since the frame before `to`, or null if it is nowhere near. */
  private match(h: Hand, to: Uint8ClampedArray | null): Point | null {
    if (!h.known || !to) return null;
    const from = h.known.image;
    // From where it was in that picture to where it was last thought to be.
    const [lx, ly] = [0, 1].map((k) => Math.round((h.moved[k] ?? 0) - (h.known?.moved[k] ?? 0))) as Point;
    const spots: number[] = [];
    for (const [x, y] of skin(h.points)) {
      const px = Math.round(x + h.known.moved[0]);
      const py = Math.round(y + h.known.moved[1]);
      if (px >= 0 && px < W && py >= 0 && py < H) spots.push(px, py);
    }
    if (spots.length < 40) return null;
    const cost = (sx: number, sy: number, stop: number): number => {
      const [dx, dy] = [sx + lx, sy + ly];
      let sum = 0;
      let n = 0;
      const limit = stop * (spots.length / 2) * 3;
      for (let i = 0; i < spots.length; i += 2) {
        const x = spots[i] ?? 0;
        const y = spots[i + 1] ?? 0;
        if (x + dx < 0 || x + dx >= W || y + dy < 0 || y + dy >= H) continue;
        const a = (y * W + x) * 4;
        const b = ((y + dy) * W + x + dx) * 4;
        for (let c = 0; c < 3; c++) sum += Math.abs((from[a + c] ?? 0) - (to[b + c] ?? 0));
        n++;
        if (sum > limit) return Infinity;
      }
      return n < spots.length / 5 ? Infinity : sum / n / 3;
    };
    let best: Point | null = null;
    let least = SAME;
    const [ex, ey] = [Math.round(h.speed[0]), Math.round(h.speed[1])];
    const attempt = (dx: number, dy: number): void => {
      const pull = PULL * Math.min(Math.hypot(dx - ex, dy - ey), Math.hypot(dx, dy));
      if (pull >= least) return;
      const v = cost(dx, dy, least) + pull;
      if (v < least) {
        least = v;
        best = [dx, dy];
      }
    };
    attempt(ex, ey);
    attempt(0, 0);
    for (let dy = -REACH; dy <= REACH; dy += 2)
      for (let dx = -REACH; dx <= REACH; dx += 2) attempt(ex + dx, ey + dy);
    if (!best) return null;
    const [bx, by] = best as Point;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) attempt(bx + dx, by + dy);
    const step = best as Point;
    h.known = { image: to, moved: [h.moved[0] + step[0], h.moved[1] + step[1]] };
    return step;
  }

  /**
   * All landmarks, moved to where the hands are in the latest frame. Following by pixels can cling to the
   * background once a hand has left, which hides nothing wrong but would draw, so this trusts it for less long.
   */
  landmarks(): Point[][] {
    const seen = this.hands.filter((h) => this.now - h.seenAt < TRUST_MS);
    return seen.map((h) => h.points.map(([x, y]): Point => [x + h.moved[0] / W, y + h.moved[1] / H]));
  }

  /** Outlines for the latest frame, as fractions of it. Stretched along the movement, to cover its blur. */
  outlines(): Point[][] {
    return this.hands.map((h) => {
      const [cx, cy] = centre(h.points);
      const shape = convexHull(h.points).map(([x, y]): Point => [
        cx + (x - cx) * GROW + h.moved[0] / W,
        cy + (y - cy) * GROW + h.moved[1] / H,
      ]);
      const [sx, sy] = [h.speed[0] / W / 2, h.speed[1] / H / 2];
      return convexHull([
        ...shape.map(([x, y]): Point => [x - sx, y - sy]),
        ...shape.map(([x, y]): Point => [x + sx, y + sy]),
      ]);
    });
  }

  /** `margin` grows the outlines, as a fraction of the hand's size. */
  draw(margin = 0): MaskImage {
    this.g ??= new OffscreenCanvas(W, H).getContext('2d', { willReadFrequently: true });
    const { g } = this;
    if (!g) throw new Error('2D canvas unavailable');
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
    g.fillStyle = g.strokeStyle = '#fff';
    g.lineJoin = 'round';
    this.outlines().forEach((hull, i) => {
      const hand = this.hands[i];
      if (!hand) return;
      const xs = hand.points.map((p) => p[0] * W);
      const ys = hand.points.map((p) => p[1] * H);
      const size = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
      // Fingers may have moved since the model last saw them.
      const stale = Math.min(1, (this.now - hand.seenAt) / 500);
      g.lineWidth = size * (FINGER + 0.05 * stale + margin) * 2;
      g.beginPath();
      hull.forEach(([x, y]) => g.lineTo(x * W, y * H));
      g.closePath();
      g.fill();
      g.stroke();
    });
    const { data: rgba } = g.getImageData(0, 0, W, H);
    const data = new Uint8Array(W * H);
    for (let i = 0; i < data.length; i++) data[i] = rgba[i * 4] ?? 0;
    return { data, width: W, height: H };
  }
}

/** Difference from the room (0..255) that is neither noise nor a soft shadow. */
const FOREIGN = 16;
/** Sizes, as shares of the frame, that a hand with some arm can have. */
const HAND = [0.002, 0.14] as const;
/** The room is known here, 0..255: a few looks are enough to tell a hand from a wall. */
const KNOWN = 110;

/**
 * Adds hands that no model finds, because they are a transparent blur or half outside the picture: any
 * smallish thing that is not in the picture of the room. The person is one large patch, which includes the
 * unknown room behind them, so their face and body are left alone. A hand can touch that patch; then it is
 * judged without the unknown parts, but only where a hand is or was a moment ago (`before`).
 * `room` has the size of the image.
 */
export function addForeign(
  hands: MaskImage,
  image: Uint8ClampedArray,
  room: Plate,
  fit: ColourFit,
  before: MaskImage | null,
): MaskImage {
  const { width: w, height: h } = hands;
  const n = w * h;
  const foreign = new Uint8Array(n);
  const other = new Uint8Array(n);
  const [r, g, b] = fit.gain;
  const [r0, g0, b0] = fit.offset.map((v) => v * 255) as [number, number, number];
  const off = (o: number, gain: number, add: number): boolean =>
    Math.abs((image[o] ?? 0) - Math.min(255, (room.rgba[o] ?? 0) * gain + add)) > FOREIGN;
  for (let i = 0, o = 0; i < n; i++, o += 4)
    if ((room.rgba[o + 3] ?? 0) < KNOWN) other[i] = 1;
    else if (off(o, r, r0) || off(o + 1, g, g0) || off(o + 2, b, b0)) foreign[i] = other[i] = 1;
  const data = hands.data.slice();
  const add = (on: Uint8Array, fits: (size: number, strange: number, hand: number) => boolean): void => {
    const { of, sizes } = patches((i) => on[i] === 1, w, h);
    const strange = new Uint32Array(sizes.length);
    const hand = new Uint32Array(sizes.length);
    for (let i = 0; i < n; i++) {
      const p = of[i] ?? -1;
      if (p < 0) continue;
      if (foreign[i]) strange[p] = (strange[p] ?? 0) + 1;
      if (hands.data[i] || before?.data[i]) hand[p] = (hand[p] ?? 0) + 1;
    }
    for (let i = 0; i < n; i++) {
      const p = of[i] ?? -1;
      const size = sizes[p] ?? 0;
      if (size > HAND[0] * n && size < HAND[1] * n && fits(size, strange[p] ?? 0, hand[p] ?? 0))
        data[i] = 255;
    }
  };
  add(vote(other, w, h, 6), (size, strange) => strange > size * 0.7);
  add(vote(foreign, w, h, 6), (size, _, hand) => hand > size * 0.25);
  return { data, width: w, height: h };
}
