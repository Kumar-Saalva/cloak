import { AirStrings } from '../../src/effects/air-strings/strings';
import { Drawing } from '../../src/effects/drawing';
import { bodyOf, headOf, partsOf, theUser } from '../../src/effects/pixel-remix/body';
import { layout, layoutHead } from '../../src/effects/pixel-remix';
import { FLY_S } from '../../src/effects/pixel-remix/flight';
import { linkRemix } from '../../src/effects/pixel-remix/link';
import { measured } from '../../src/effects/pixel-remix/portrait';
import { RemixSession, UNUSED, type RemixAnswer, type RemixAsk } from '../../src/effects/pixel-remix/session';
import { Pictures } from '../../src/effects/pictures';
import type { Params, PosePoint } from '../../src/effects/types';
import { Compositor } from '../../src/gl/compositor';
import type { MlClient } from '../../src/ml/client';
import { measureMask } from '../../src/ml/segmenter';
import { IDENTITY } from '../../src/pipeline/exposure';
import type { Mask } from '../../src/shared/ml-protocol';
import { person } from '../hand-poses';

/**
 * Somebody in front of a pure green wall. Then it is certain which pixels are made of the user, and whether any of
 * the wall is in them.
 */
const [W, H] = [1280, 720];
const FPS = 30;
/** The flight, and one second after it. */
const FRAMES = 80;
/** With only the head, how long it takes to fade in. */
const FADE = 12;
/** So much more green than red, of 255, is some of the wall. */
const WALL = 10;
const canvas = (w = W, h = H): OffscreenCanvasRenderingContext2D =>
  new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true })!;

const alone = canvas();
{
  const clothes = alone.createLinearGradient(W * 0.3, 0, W * 0.7, H);
  clothes.addColorStop(0, '#e8e0d8');
  clothes.addColorStop(1, '#4a3038');
  alone.fillStyle = clothes;
  alone.beginPath();
  alone.roundRect(W * 0.34, H * 0.62, W * 0.32, H * 0.6, 80);
  alone.fill();
  alone.fillStyle = '#b88060';
  alone.fillRect(W * 0.46, H * 0.5, W * 0.08, H * 0.2);
  alone.fillStyle = '#1c1412';
  alone.beginPath();
  alone.ellipse(W / 2, H * 0.4, 112, 148, 0, 0, 7);
  alone.fill();
  const skin = alone.createLinearGradient(W * 0.42, 0, W * 0.58, 0);
  skin.addColorStop(0, '#f0c8a8');
  skin.addColorStop(1, '#a06848');
  alone.fillStyle = skin;
  alone.beginPath();
  alone.ellipse(W / 2, H * 0.44, 88, 120, 0, 0, 7);
  alone.fill();
}
const scene = canvas();
const small = canvas(256, 144);
small.imageSmoothingQuality = 'high';
function pose(shift: number): Mask {
  scene.fillStyle = '#00ff00';
  scene.fillRect(0, 0, W, H);
  scene.drawImage(alone.canvas, shift * W, 0);
  small.clearRect(0, 0, 256, 144);
  small.drawImage(alone.canvas, shift * 256, 0, 256, 144);
  const alpha = small.getImageData(0, 0, 256, 144).data;
  return {
    ...measureMask(
      Float32Array.from({ length: 256 * 144 }, (_, i) => alpha[i * 4 + 3]! / 255),
      256,
      144,
      null,
    ),
    motion: 0,
  };
}
const portrait = measured(
  128,
  Uint8Array.from({ length: 128 * 128 * 4 }, (_, i) => {
    const [x, y] = [(i >> 2) % 128, i >> 9];
    if (i % 4 === 3) return Math.hypot(x - 64, (y - 64) * 0.8) < 48 ? 255 : 0;
    return 128 + 100 * Math.sin(x / 12) * Math.cos(y / 9);
  }),
);

export interface Report {
  frames: number;
  settledAfter: number;
  /** Pixels away from the user and the portrait that are not exactly as the camera gave them. */
  touched: number;
  /** Cells of the user with some of the wall in them. */
  tainted: number;
  /** Share of the finished pictures that shows the user with some of the wall in them. */
  greenish: number;
  /** Frames in which a cell of the user was missing, used twice, or not theirs. */
  wrong: number;
  /** Share of the picture that changes at once, at most, from the end of the flight on. */
  jump: number;
  /** Share of the cells with another partner than in the frame before: on average. */
  changes: number;
}

/** `person` has the whole face in one point. This one has it where it is drawn above. */
function faced(points: PosePoint[]): PosePoint[] {
  const at = [
    [2, 0.52, 0.41],
    [5, 0.48, 0.41],
    [7, 0.565, 0.43],
    [8, 0.435, 0.43],
    [9, 0.51, 0.52],
    [10, 0.49, 0.52],
  ] as const;
  for (const [i, x, y] of at) points[i] = { x, y, visible: 0.95 };
  return points;
}

async function run(moves: boolean, id: string, params: Params): Promise<Report> {
  const headOnly = id === 'remixhead';
  let started = 0;
  const session = new RemixSession(() => 0);
  const asks: RemixAsk[] = [];
  let answer: RemixAnswer | null = null;
  let answered = 0;
  linkRemix({
    ready: true,
    request: (type: string, { ask }: { ask: RemixAsk }) => {
      if (type === 'remixPicture') return Promise.resolve(portrait);
      if (type !== 'remix') return Promise.resolve(null);
      asks.push(ask);
      answer = session.next(ask);
      answered = asks.length;
      return Promise.resolve(answer);
    },
  } as unknown as MlClient);
  const rgba = new Uint8Array(W * H * 4);
  for (let i = 0; i < rgba.length; i += 4) rgba.set([0, 255, 0, 255], i);
  const plate = { width: W, height: H, rgba, captured: true };
  const compositor = new Compositor();
  const pictures = new Pictures(() => Promise.reject(new Error('no pictures here')));
  const out = canvas();
  const report: Report = {
    frames: 0,
    settledAfter: 0,
    touched: 0,
    tainted: 0,
    greenish: 0,
    wrong: 0,
    changes: 0,
    jump: 0,
  };
  let last: RemixAnswer | null = null;
  let before: Uint8ClampedArray | null = null;
  let place: ReturnType<typeof layout> | null = null;
  for (let i = 0; i < 700 && report.frames < FRAMES; i++) {
    const shift = moves && report.frames ? 0.08 * Math.sin(report.frames / 6) : 0;
    const mask = pose(shift);
    const landmarks = faced(person({})).map((p) => ({ ...p, x: p.x + shift }));
    const needs = compositor.effects.update([{ id, params, starts: 1 }], 1 / FPS);
    const picture = new VideoFrame(scene.canvas, { timestamp: i * 33_333 });
    const asked = answered;
    const made = compositor.render(
      {
        frame: picture,
        mask,
        classes: null,
        drift: [0, 0],
        shape: null,
        hideHands: false,
        plate,
        fit: IDENTITY,
        region: 'person',
        learn: false,
        frames: 1,
        margin: 3,
        astray: false,
        rush: false,
        quality: { particles: 1, secondaryEvery: 1, resolution: 1, refine: true },
      },
      {
        transition: 'fade',
        progress: 0,
        strength: 1,
        tint: 0,
        refraction: 0,
        shift: 0,
        timeS: 1,
        dilatePx: 10,
        featherPx: 4,
      },
      {
        cut: needs.person,
        clean: needs.clean,
        mask,
        hands: [],
        found: [],
        drawing: new Drawing(),
        strings: new AirStrings(),
        pose: landmarks,
        face: null,
        visible: 1,
        voice: 0,
        avatar: () => null,
        timeS: i / FPS,
        dt: 1 / FPS,
        particles: 1,
        pictures,
        backdropId: '',
        popups: null,
      },
    );
    picture.close();
    out.drawImage(made, 0, 0);
    // The answer to this frame, or none when the effect has not started yet.
    for (let n = 0; n < 40 && answered === asked; n++) await new Promise((r) => setTimeout(r, 1));
    const now = answer as RemixAnswer | null;
    const ask = asks.at(-1);
    if (!now || !ask) continue;
    place ??= headOnly
      ? { grid: layoutHead(portrait, headOf(landmarks, W / H)!).grid, at: [0, 0] }
      : layout(portrait, bodyOf(landmarks, W / H)!, theUser(mask, partsOf(landmarks)).outline);
    const { cells } = ask;
    const users = Array.from({ length: cells.length / 4 }, (_, c) => c).filter(
      (c) => cells[c * 4 + 3]! > 127,
    );
    const used = [...now.from].filter((s) => s !== UNUSED);
    if (
      used.length !== users.length ||
      used.length !== new Set(used).size ||
      used.some((s) => cells[s * 4 + 3]! < 128)
    )
      report.wrong++;
    for (const c of users) if (cells[c * 4 + 1]! > cells[c * 4]! + WALL) report.tainted++;
    started ||= i;
    if (headOnly ? i < started + FADE : needs.clean < 1) {
      if (!now.settled) report.settledAfter = i;
      last = now;
      continue;
    }
    report.frames++;
    report.changes += [...now.from].filter((s, d) => s !== last!.from[d]).length / users.length / FRAMES;
    last = now;
    // Where the portrait can be: its grid, which does not turn here.
    const body = (headOnly ? headOf : bodyOf)(landmarks, W / H)!;
    const half = (place.grid.side * body.scale) / 2;
    const [gx, gy] = [body.x + place.grid.x * body.scale, body.y + place.grid.y * body.scale];
    const [is, was] = [out.getImageData(0, 0, W, H).data, scene.getImageData(0, 0, W, H).data];
    if (before && report.frames > (FLY_S - 0.1) * FPS) {
      let n = 0;
      for (let p = 0; p < is.length; p += 4) if (Math.abs(is[p]! - before[p]!) > 16) n++;
      report.jump = Math.max(report.jump, n / (W * H));
    }
    before = is;
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const p = (y * W + x) * 4;
        const [r, g, b] = [is[p]!, is[p + 1]!, is[p + 2]!];
        const outside = Math.abs(x / H - gx) > half + 0.01 || Math.abs(y / H - gy) > half + 0.01;
        // The user is hidden a little wider than they are.
        const near = !headOnly && Math.abs(x / W - 0.5 - shift) < 0.2;
        if (outside && !near && (r !== was[p] || g !== was[p + 1] || b !== was[p + 2])) report.touched++;
        // The wall is pure green, so only the user has red. What still is the camera's picture does not count.
        if (headOnly && r === was[p] && g === was[p + 1] && b === was[p + 2]) continue;
        if (r > 8 && g > r + WALL) report.greenish += 1 / (W * H * FRAMES);
      }
  }
  return report;
}

Object.assign(window, { remixBench: { run, linked: linkRemix } });
