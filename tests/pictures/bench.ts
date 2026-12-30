import { EFFECTS } from '../../src/effects';
import { CANONICAL, fitPose, toHeights, TRIANGLES, type Face } from '../../src/effects/face-pose';
import { AirStrings } from '../../src/effects/air-strings/strings';
import { tuningOf } from '../../src/effects/air-strings/scales';
import { Drawing } from '../../src/effects/drawing';
import { Pictures } from '../../src/effects/pictures';
import type { Active } from '../../src/effects/runner';
import type { Hand, Params } from '../../src/effects/types';
import { Compositor, type LookInput, type Region } from '../../src/gl/compositor';
import type { Plate } from '../../src/gl/room';
import { makePicture } from '../../src/ml/pictures';
import { measureMask } from '../../src/ml/segmenter';
import { IDENTITY } from '../../src/pipeline/exposure';
import { LOOKS } from '../../src/pipeline/looks';
import type { AvatarPicture, Mask, PictureData } from '../../src/shared/ml-protocol';
import type { TransitionName } from '../../src/shared/types';
import { faceResult } from '../face-poses';
import { fist, hand, person, point, seen } from '../hand-poses';

/** Runs in the test's page. Everything is made up and nothing depends on the clock, so pictures repeat. */
const [W, H] = [640, 360];
const ASPECT = W / H;
const FPS = 30;

const canvas = (w = W, h = H): OffscreenCanvasRenderingContext2D =>
  new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true })!;

function drawRoom(g: OffscreenCanvasRenderingContext2D): void {
  const wall = g.createLinearGradient(0, 0, W, H);
  wall.addColorStop(0, '#c9c2b4');
  wall.addColorStop(1, '#a79f90');
  g.fillStyle = wall;
  g.fillRect(0, 0, W, H);
  g.fillStyle = '#6d5138';
  g.fillRect(0, 300, W, 60);
  g.fillStyle = '#3d5a73';
  g.fillRect(40, 40, 130, 90);
  g.fillStyle = '#8a4b3a';
  for (let i = 0; i < 6; i++) g.fillRect(470 + i * 22, 60 + (i % 3) * 8, 16, 90 - (i % 3) * 8);
  g.fillStyle = '#4a3524';
  g.fillRect(455, 150, 150, 8);
}

const HEAD = faceResult();
const at = (i: number): [number, number] => [HEAD.points[i * 3]! * W, HEAD.points[i * 3 + 1]! * H];
/** Somebody who does not exist, sitting where the made-up landmarks are. */
function drawPerson(g: OffscreenCanvasRenderingContext2D): void {
  g.fillStyle = '#3f6f8f';
  g.beginPath();
  g.roundRect(W * 0.36, H * 0.66, W * 0.28, H * 0.6, 50);
  g.fill();
  g.fillStyle = '#c98f6b';
  g.fillRect(W * 0.47, H * 0.55, W * 0.06, H * 0.15);
  g.fillStyle = '#2b1d16';
  g.beginPath();
  g.ellipse(W / 2, H * 0.41, 62, 78, 0, 0, 7);
  g.fill();
  for (let t = 0; t < TRIANGLES.length; t += 3) {
    const [a, b, c] = [TRIANGLES[t]!, TRIANGLES[t + 1]!, TRIANGLES[t + 2]!];
    const light = 0.75 + 0.03 * CANONICAL[a * 3 + 2]! + 0.012 * CANONICAL[a * 3 + 1]!;
    g.fillStyle = g.strokeStyle = `rgb(${214 * light} ${156 * light} ${122 * light})`;
    g.beginPath();
    for (const i of [a, b, c]) g.lineTo(...at(i));
    g.closePath();
    g.fill();
    g.stroke();
  }
  const dot = (i: number, r: number, colour: string, wide = r): void => {
    g.fillStyle = colour;
    g.beginPath();
    g.ellipse(...at(i), wide, r, 0, 0, 7);
    g.fill();
  };
  for (const i of [468, 473]) {
    dot(i, 5, '#f4f1ea', 9);
    dot(i, 4, '#3b2a20');
  }
  dot(13, 5, '#9a3f3f', 17);
}

const room = canvas();
drawRoom(room);
const plate: Plate = {
  width: W,
  height: H,
  rgba: new Uint8Array(room.getImageData(0, 0, W, H).data.buffer),
  captured: true,
};
const alone = canvas();
drawPerson(alone);
const scene = canvas();
const small = canvas(256, 144);
/** The camera picture and the person mask, with the person this far to the side, as a share of the width. */
function pose(shift: number): Mask {
  drawRoom(scene);
  scene.drawImage(alone.canvas, shift * W, 0);
  small.clearRect(0, 0, 256, 144);
  small.drawImage(alone.canvas, shift * 256, 0, 256, 144);
  const alpha = small.getImageData(0, 0, 256, 144).data;
  const sure = Float32Array.from({ length: 256 * 144 }, (_, i) => alpha[i * 4 + 3]! / 255);
  return { ...measureMask(sure, 256, 144, null), motion: 0 };
}
let mask = pose(0);
/** Face and hair, then clothes. */
const classes = {
  width: 256,
  height: 144,
  data: Uint8Array.from({ length: 256 * 144 * 2 }, (_, i) => {
    const row = Math.floor(i / 512) / 144;
    return row < 0.66 === (i % 2 === 0) ? mask.data[i >> 1]! : 0;
  }),
};

const points = toHeights(HEAD, ASPECT);
const face: Face = {
  points,
  pose: fitPose(points),
  expressions: { ...HEAD.expressions, jaw: 0.5 },
  shown: 1,
};

const waiting = new Set<Promise<unknown>>();
/** The user's own background, for the one effect that shows it. */
function ownPicture(): PictureData {
  const g = canvas(320, 240);
  g.fillStyle = '#1f7a4d';
  g.fillRect(0, 0, 320, 240);
  g.fillStyle = '#f2d24b';
  g.fillRect(40, 40, 120, 160);
  const rgba = new Uint8Array(g.getImageData(0, 0, 320, 240).data.buffer);
  return { kind: 'frames', width: 320, height: 240, frames: [{ rgba, ms: 1000 }] };
}
const pictures = new Pictures((r) => {
  const made = r.kind === 'image' ? Promise.resolve(ownPicture()) : makePicture(r);
  waiting.add(made);
  void made.finally(() => waiting.delete(made));
  return made;
});
/** Stands in for the avatar, which is drawn by a worker: a green figure, first row at the bottom. */
const avatar: AvatarPicture = (() => {
  const g = canvas();
  g.setTransform(1, 0, 0, -1, 0, H);
  g.fillStyle = '#4fbf7a';
  g.beginPath();
  g.arc(W / 2, H * 0.42, 80, 0, 7);
  g.rect(W * 0.35, H * 0.62, W * 0.3, H * 0.4);
  g.fill();
  return { width: W, height: H, rgba: new Uint8Array(g.getImageData(0, 0, W, H).data.buffer) };
})();

const PARAMS: Record<string, Params> = {
  nametag: { name: 'Asha Rao', title: 'Design' },
  captions: { text: 'This is what I said' },
  timer: { passed: 65 },
  fire: { when: 'always' },
  sparkles: { when: 'always' },
  surprise: { when: 'always' },
};
/** The hands at time `t` in seconds. */
const handsOf = (id: string, t: number): Hand[] => {
  if (id === 'charge') return [{ points: fist([0.2, 0.6]) }];
  if (id === 'energy') return [{ points: hand([0.44, 0.65]) }, { points: hand([0.56, 0.65]) }];
  return [{ points: hand([0.2, 0.6 - t * 0.02]) }, { points: hand([0.8, 0.6 - t * 0.02]) }];
};
function harp(): AirStrings {
  const strings = new AirStrings();
  strings.restart(true, tuningOf({}));
  return strings;
}
function written(): Drawing {
  const drawing = new Drawing();
  const style = { colour: '#ff3b3b', width: 0.012, bySpeed: false, pinch: false, tidy: false, portal: false, readable: false }; // prettier-ignore
  for (let i = 0; i < 40; i++)
    drawing.write([seen(point([0.15 + i * 0.016, 0.3 + 0.08 * Math.sin(i / 4)]))], ASPECT, i / FPS, style);
  drawing.write([], ASPECT, 3, style);
  return drawing;
}

const NO_LOOK: LookInput = {
  transition: 'fade',
  progress: 0,
  strength: 1,
  tint: 0,
  refraction: 0,
  shift: 0,
  timeS: 1,
  dilatePx: 10,
  featherPx: 4,
};

let compositor: Compositor;
const running = (id: string): boolean =>
  (compositor.effects as unknown as { running: Map<string, unknown> }).running.has(id);
let clock = 0;
let count = 0;
function frame(active: Active[], look: LookInput = NO_LOOK, region: Region = 'person'): OffscreenCanvas {
  const id = active[0]?.id ?? '';
  clock += 1 / FPS;
  // A trail needs somebody who moves.
  if (id === 'echo') mask = pose(0.1 * Math.sin(clock * 5));
  const needs = compositor.effects.update(active, 1 / FPS);
  const picture = new VideoFrame(scene.canvas, { timestamp: count++ * 33_333 });
  try {
    return compositor.render(
      {
        frame: picture,
        mask,
        classes,
        drift: [0, 0],
        shape: null,
        hideHands: false,
        plate,
        fit: IDENTITY,
        region,
        learn: false,
        frames: 1,
        margin: 3,
        astray: false,
        rush: false,
        quality: { particles: 1, secondaryEvery: 1, resolution: 1, refine: true },
      },
      look,
      {
        cut: needs.person,
        clean: needs.clean,
        mask,
        hands: needs.hands ? handsOf(id, count / FPS) : [],
        found: [],
        drawing: id === 'draw' ? written() : new Drawing(),
        strings: id === 'strings' ? harp() : new AirStrings(),
        pose: needs.pose ? person({ raised: id === 'raise' }) : null,
        face: needs.face ? face : null,
        visible: 1,
        voice: 0.6,
        avatar: () => ({ ...avatar, age: 0 }),
        timeS: clock,
        dt: 1 / FPS,
        particles: 1,
        pictures,
        backdropId: 'own',
        popups: null,
      },
    );
  } finally {
    picture.close();
  }
}

const breath = (): Promise<unknown> => new Promise((r) => setTimeout(r, 0));
const packed = async (c: OffscreenCanvas): Promise<string> => {
  const g = canvas();
  g.drawImage(c, 0, 0);
  const bytes = new Uint8Array(
    await (await g.canvas.convertToBlob({ type: 'image/webp', quality: 0.92 })).arrayBuffer(),
  );
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s);
};

/** The effect as it looks `seconds` after its start. */
async function effect(id: string, seconds: number): Promise<string> {
  const active = [{ id, params: PARAMS[id] ?? {}, starts: 1 }];
  // Once to have the shaders compiled and the pictures made, which takes as long as it takes.
  for (let i = 0, calm = 0; i < 400 && calm < 4; i++) {
    frame(active);
    await breath();
    calm = running(id) && !waiting.size ? calm + 1 : 0;
  }
  if (!running(id)) throw new Error(`${id} did not start`);
  for (let i = 0; i < 10; i++) frame([]);
  if (running(id)) throw new Error(`${id} did not stop`);
  // The hands move with the count, and shaders lose precision as time grows.
  [clock, count] = [0, 0];
  let last: OffscreenCanvas | null = null;
  for (let i = 0; i < seconds * FPS; i++) last = frame(active);
  const out = await packed(last!);
  if (id === 'echo') mask = pose(0);
  for (let i = 0; i < 10; i++) frame([]);
  return out;
}

const MODES: Record<string, { look: Partial<LookInput>; region?: Region }> = {
  vanish: { look: { progress: 1 } },
  ghost: { look: { progress: 1, strength: 0.6, tint: 1 } },
  predator: { look: { progress: 1, tint: LOOKS.predator.tint, refraction: LOOKS.predator.refraction } },
  head: { look: { progress: 1 }, region: 'exceptHead' },
  headless: { look: { progress: 1 }, region: 'head' },
  clothes: { look: { progress: 1 }, region: 'clothes' },
};
async function mode(name: string): Promise<string> {
  const { look, region } = MODES[name] ?? {
    look: { progress: name === 'shimmer' ? 0.7 : 0.45, transition: name as TransitionName },
  };
  let last: OffscreenCanvas | null = null;
  // The region settles over a few frames.
  for (let i = 0; i < 12; i++) last = frame([], { ...NO_LOOK, ...look }, region);
  await breath();
  return packed(last!);
}

Object.assign(window, {
  bench: {
    effects: EFFECTS.map(({ id, seconds }) => ({ id, seconds })),
    modes: [...Object.keys(MODES), 'fade', 'shimmer', 'dust', 'sparkle', 'glitch'],
    start: () => void (compositor = new Compositor()),
    effect,
    mode,
  },
});
