import type { Plate } from '../gl/room';
import type { Grey } from './align';
import type { Mask } from '../shared/ml-protocol';

/** Per channel: live = gain * plate + offset, with colours in 0..1. */
export interface ColourFit {
  gain: [number, number, number];
  offset: [number, number, number];
}
export const IDENTITY: ColourFit = { gain: [1, 1, 1], offset: [0, 0, 0] };

/** The picture as it would look in the light of the room picture. A webcam's drifting colours would otherwise
 * make one thing look like another. */
export function inRoomLight(image: ImageData, { gain, offset }: ColourFit): ImageData {
  const data = new Uint8ClampedArray(image.data);
  for (const c of [0, 1, 2] as const)
    for (let i = c; i < data.length; i += 4) data[i] = ((data[i] ?? 0) - offset[c] * 255) / gain[c];
  return new ImageData(data, image.width, image.height);
}

/** One sample per 4x4 mask pixels: 64x36 points, plenty for two unknowns per channel. */
const STEP = 4;
/** Only pixels the model is sure are background... */
const BACKGROUND = 0.1 * 255;
/** ...and not clipped, since clipped values no longer follow the lighting. */
const DARK = 8;
const BRIGHT = 247;
const MIN_POINTS = 150;
/** Fraction of the way to the new fit per frame: settles in ~5 frames, but does not pass on noise. */
const FOLLOW = 0.35;
/** Points this close to a line agree with it: above sensor noise, below any visible mismatch. */
const TOLERANCE = 0.025;
const GUESSES = 40;
/** Webcams do not change contrast more than this. Beyond it, a bright wall alone would decide the rest. */
const GAINS = [0.7, 1.4] as const;

/** A background sample this far from the matched photo shows something else. */
const DIFFERENT = 0.1;
/** Share of the background that must differ to conclude that the camera or the light changed. */
const MOVED_SHARE = 0.18;
/**
 * In front of a plain wall a moved camera changes little except around edges, so samples next to one are
 * also judged by themselves. A shift changes one side of each edge: half of them.
 */
const EDGE_SHARE = 0.3;
const MIN_EDGES = 40;
/** About a second at 30 fps, longer than someone walking past the edge of the mask. */
const MOVED_FRAMES = 25;
/** Lining up is tried earlier, once the camera has come to rest: after this many frames that do not fit... */
const EARLY_FRAMES = 8;
/** ...of which the last few hardly differ from each other: so many samples may, by more than so much. */
const REST_FRAMES = 4;
const REST_SHARE = 0.04;
const REST = 14;
/** Frames a sample must stay clear before it is learned, as in the LEARN shader. */
const CONFIRMED = 8;
/** Differences this old stop the learning, or a bumped camera would be learned over the good picture. */
const PAUSE_FRAMES = 3;
/** After lining the picture up it is touched up quickly for about a second and a half. */
const RUSH_FRAMES = 45;
/** About 3 seconds. */
const IGNORE_FRAMES = 90;

/** Any part of the person this sure has more person below it. */
const PERSON = 0.6 * 255;

/**
 * Fits y = a*x + b where many points may be wrong (people the mask missed, moved objects). Each guess
 * draws a line through two points; the line most points agree with wins (RANSAC), then least squares
 * over the agreeing points refines it. A plain fit would be dragged off by the outliers.
 */
export function robustFit(x: number[], y: number[], previous: [number, number] = [1, 0]): [number, number] {
  const n = x.length;
  const votes = (a: number, b: number): number => {
    let count = 0;
    for (let i = 0; i < n; i += 4) if (Math.abs((y[i] ?? 0) - a * (x[i] ?? 0) - b) < TOLERANCE) count++;
    return count;
  };
  let best = previous;
  let most = votes(...previous);
  // A fixed pseudo-random sequence: the same frame always gives the same answer.
  let seed = 1;
  const pick = (): number => (seed = (seed * 48271) % 2147483647) % n;
  for (let g = 0; g < GUESSES; g++) {
    const i = pick();
    const j = pick();
    const dx = (x[j] ?? 0) - (x[i] ?? 0);
    // Points of similar colour say nothing about gain, so they vote for a pure offset.
    const a = Math.abs(dx) < 0.1 ? previous[0] : ((y[j] ?? 0) - (y[i] ?? 0)) / dx;
    if (a < GAINS[0] || a > GAINS[1]) continue;
    const b = (y[i] ?? 0) - a * (x[i] ?? 0);
    const count = votes(a, b);
    if (count > most) {
      most = count;
      best = [a, b];
    }
  }

  let m = 0;
  let mx = 0;
  let my = 0;
  const agree: number[] = [];
  for (let i = 0; i < n; i++)
    if (Math.abs((y[i] ?? 0) - best[0] * (x[i] ?? 0) - best[1]) < TOLERANCE) {
      agree.push(i);
      m++;
      mx += x[i] ?? 0;
      my += y[i] ?? 0;
    }
  if (m < n / 5) return previous;
  mx /= m;
  my /= m;
  let xx = 0;
  let xy = 0;
  for (const i of agree) {
    xx += ((x[i] ?? 0) - mx) ** 2;
    xy += ((x[i] ?? 0) - mx) * ((y[i] ?? 0) - my);
  }
  // On a blank wall the gain is undetermined, so lean on the winning guess.
  const prior = m * 1e-3;
  const a = Math.min(GAINS[1], Math.max(GAINS[0], (xy + prior * best[0]) / (xx + prior)));
  return [a, my - a * mx];
}

/**
 * Keeps the room picture matched to the live light as the webcam adjusts itself, and notices when the
 * picture no longer fits at all. It works on a coarse grid on the CPU. While the GPU learns the room,
 * this grid learns alongside by the same rules, which saves reading textures back.
 */
export class RoomMatcher {
  fit: ColourFit = IDENTITY;
  /** The room no longer looks like the picture, even after matching the light. */
  moved = false;
  /** It may be the same room from a new angle, seen steadily: worth one try before concluding `moved`. */
  resting = false;
  private tried = false;
  private restFrames = 0;
  private before = new Uint8Array();
  private source: Plate | null = null;
  private live = new Uint8Array();
  private grid = new Float32Array();
  private known = new Uint8Array();
  private streak = new Uint8Array();
  private size = { w: 0, h: 0, gw: 0, gh: 0 };
  private fresh = true;
  private strangeFrames = 0;
  private rushFrames = 0;
  /** The last camera picture in grey, with the person left out. */
  private readonly grey: Grey = { w: 0, h: 0, v: new Float32Array(), ok: new Uint8Array() };

  /** Copies the samples it needs; call before the image is transferred away. */
  observe(image: ImageData): void {
    const { width: w, height: h } = image;
    if (this.size.w !== w || this.size.h !== h) {
      const gw = Math.floor(w / STEP);
      const gh = Math.floor(h / STEP);
      this.size = { w, h, gw, gh };
      this.live = new Uint8Array(gw * gh * 3);
      this.source = null;
    }
    if (this.grey.v.length !== w * h)
      Object.assign(this.grey, { w, h, v: new Float32Array(w * h), ok: new Uint8Array(w * h) });
    for (let i = 0, o = 0; i < w * h; i++, o += 4)
      this.grey.v[i] =
        (image.data[o] ?? 0) * 0.3 + (image.data[o + 1] ?? 0) * 0.59 + (image.data[o + 2] ?? 0) * 0.11;
    const { gw, gh } = this.size;
    this.before = this.live.slice();
    for (let y = 0, o = 0; y < gh; y++)
      for (let x = 0; x < gw; x++) {
        const i = ((y * STEP + 2) * w + x * STEP + 2) * 4;
        for (let c = 0; c < 3; c++) this.live[o++] = image.data[i + c] ?? 0;
      }
  }

  /**
   * `mask` null means that nobody was looked for: match the light, but conclude and learn nothing.
   * `frames`: how many camera frames have passed since the last call.
   */
  update(source: Plate, mask: Mask | null, frames = 1): ColourFit {
    const { w, h, gw, gh } = this.size;
    if (!gw || (mask && (mask.width !== w || mask.height !== h))) return this.fit;
    if (this.source !== source) this.load(source);
    const clear = new Uint8Array(gw * gh);
    for (let y = 0, i = 0; y < gh; y++)
      for (let x = 0; x < gw; x++, i++)
        clear[i] = !mask || (mask.data[(y * STEP + 2) * w + x * STEP + 2] ?? 255) <= BACKGROUND ? 1 : 0;
    if (mask)
      for (let x = 0; x < gw; x++)
        for (let y = 0, below = false; y < gh; y++) {
          if (below) clear[y * gw + x] = 0;
          below ||= (mask.data[(y * STEP + 2) * w + x * STEP + 2] ?? 0) > PERSON;
        }

    this.match(clear);
    if (mask) {
      this.compare(clear, source.captured, Math.min(frames, MOVED_FRAMES / 4));
      if (!source.captured && !this.paused) this.learn(clear);
      this.rushFrames = Math.max(0, this.rushFrames - frames);
    }
    return this.fit;
  }

  /** The view does not fit right now, so nothing of it should be learned. */
  get paused(): boolean {
    return this.strangeFrames > PAUSE_FRAMES && !this.rushFrames;
  }
  get rushing(): boolean {
    return this.rushFrames > 0;
  }

  /** Something is in the way, but the camera has not moved: do not ask again soon. */
  ignore(): void {
    if (!this.moved) return;
    this.strangeFrames = -IGNORE_FRAMES;
    this.moved = false;
  }

  /** What the camera sees of the room right now, for finding the room picture in it. */
  view(mask: Mask): Grey {
    this.tried = true;
    this.resting = false;
    const { w, h, v } = this.grey;
    // The mask's soft outline is left out too.
    return { w, h, v: v.slice(), ok: Uint8Array.from(mask.data, (m) => (m <= BACKGROUND / 2 ? 1 : 0)) };
  }

  /** The room picture was lined up with the new view. It is touched up quickly now. */
  realigned(room: Plate): void {
    this.load(room);
    this.rushFrames = RUSH_FRAMES;
  }

  /** The light may have changed while no effect was running: take the next fit at once. */
  restart(): void {
    this.fresh = true;
  }

  private match(clear: Uint8Array): void {
    const next: ColourFit = { gain: [...this.fit.gain], offset: [...this.fit.offset] };
    let measured = false;
    for (const c of [0, 1, 2] as const) {
      const xs: number[] = [];
      const ys: number[] = [];
      for (let i = 0; i < clear.length; i++) {
        if (!clear[i] || !this.known[i]) continue;
        const p = this.grid[i * 3 + c] ?? 0;
        const l = this.live[i * 3 + c] ?? 0;
        if (p < DARK || p > BRIGHT || l < DARK || l > BRIGHT) continue;
        xs.push(p / 255);
        ys.push(l / 255);
      }
      // Someone filling the picture leaves nothing to compare, so the last fit stands.
      if (xs.length < MIN_POINTS) continue;
      const [a, b] = robustFit(xs, ys, [this.fit.gain[c], this.fit.offset[c]]);
      const k = this.fresh ? 1 : FOLLOW;
      next.gain[c] += (a - next.gain[c]) * k;
      next.offset[c] += (b - next.offset[c]) * k;
      measured = true;
    }
    if (measured) this.fresh = false;
    this.fit = next;
  }

  private compare(clear: Uint8Array, trusted: boolean, frames: number): void {
    let seen = 0;
    let strange = 0;
    let edges = 0;
    let strangeEdges = 0;
    const { gain, offset } = this.fit;
    const { gw } = this.size;
    const step = (i: number, j: number): number =>
      this.known[j] ? Math.abs((this.grid[i * 3 + 1] ?? 0) - (this.grid[j * 3 + 1] ?? 0)) : 0;
    for (let i = 0; i < clear.length; i++) {
      if (!clear[i] || !this.known[i]) continue;
      seen++;
      const edge =
        Math.max(step(i, i + 1), step(i, i - 1), step(i, i + gw), step(i, i - gw)) > DIFFERENT * 255;
      if (edge) edges++;
      for (const c of [0, 1, 2] as const) {
        const want = ((this.grid[i * 3 + c] ?? 0) / 255) * gain[c] + offset[c];
        // Clipped like the camera would, or bright windows would count as different.
        if (Math.abs((this.live[i * 3 + c] ?? 0) / 255 - Math.min(1, Math.max(0, want))) > DIFFERENT) {
          strange++;
          if (edge) strangeEdges++;
          break;
        }
      }
    }
    const enough = seen > clear.length * (trusted ? 0.25 : 0.15);
    const different =
      strange > seen * MOVED_SHARE || (edges > MIN_EDGES && strangeEdges > edges * EDGE_SHARE);
    this.strangeFrames =
      this.strangeFrames < 0
        ? Math.min(0, this.strangeFrames + frames)
        : enough && different
          ? this.strangeFrames + frames
          : 0;
    this.moved = this.strangeFrames >= MOVED_FRAMES;
    let changing = 0;
    for (let i = 0; i < clear.length; i++)
      if (clear[i] && Math.abs((this.live[i * 3 + 1] ?? 0) - (this.before[i * 3 + 1] ?? 0)) > REST)
        changing++;
    this.restFrames = changing > seen * REST_SHARE ? 0 : this.restFrames + frames;
    if (this.strangeFrames <= 0) this.tried = false;
    this.resting = !this.tried && this.strangeFrames >= EARLY_FRAMES && this.restFrames >= REST_FRAMES;
  }

  private learn(clear: Uint8Array): void {
    const { gain, offset } = this.fit;
    for (let i = 0; i < clear.length; i++) {
      const s = clear[i] ? Math.min(255, (this.streak[i] ?? 0) + 1) : 0;
      this.streak[i] = s;
      if (!s || (this.known[i] && s < CONFIRMED)) continue;
      // As in the LEARN shader: what is known well gives way slowly to something else.
      const other =
        !this.rushFrames &&
        [0, 1, 2].some((c) => {
          const o = i * 3 + c;
          const want = (this.grid[o] ?? 0) * (gain[c] ?? 1) + (offset[c] ?? 0) * 255;
          return Math.abs((this.live[o] ?? 0) - want) > DIFFERENT * 255;
        });
      const k = !this.known[i] ? 1 : this.rushFrames ? 0.4 : other ? 0.004 : 0.06;
      this.known[i] = 1;
      for (const c of [0, 1, 2] as const) {
        const o = i * 3 + c;
        const seen = Math.min(255, Math.max(0, ((this.live[o] ?? 0) - offset[c] * 255) / gain[c]));
        this.grid[o] = (this.grid[o] ?? 0) + (seen - (this.grid[o] ?? 0)) * k;
      }
    }
  }

  private load(source: Plate): void {
    this.source = source;
    this.fit = IDENTITY;
    this.moved = false;
    this.resting = false;
    this.tried = false;
    this.strangeFrames = 0;
    this.rushFrames = 0;
    this.restart();
    const { w, h, gw, gh } = this.size;
    this.grid = new Float32Array(gw * gh * 3);
    this.known = new Uint8Array(gw * gh);
    this.streak = new Uint8Array(gw * gh);
    const sx = source.width / w;
    const sy = source.height / h;
    for (let y = 0, i = 0; y < gh; y++)
      for (let x = 0; x < gw; x++, i++) {
        // Averages the area one downscaled camera pixel covers.
        const sum = [0, 0, 0, 0];
        let n = 0;
        for (let v = Math.floor((y * STEP + 2) * sy); v < (y * STEP + 3) * sy; v++)
          for (let u = Math.floor((x * STEP + 2) * sx); u < (x * STEP + 3) * sx; u++, n++)
            for (let c = 0; c < 4; c++)
              sum[c] = (sum[c] ?? 0) + (source.rgba[(v * source.width + u) * 4 + c] ?? 0);
        for (let c = 0; c < 3; c++) this.grid[i * 3 + c] = (sum[c] ?? 0) / Math.max(1, n);
        this.known[i] = (sum[3] ?? 0) / Math.max(1, n) > 230 ? 1 : 0;
      }
  }
}
