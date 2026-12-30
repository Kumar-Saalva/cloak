import type { Gpu, Target } from '../gl/gpu';
import type { Point } from '../shared/ml-protocol';
import { PRELUDE, rgb } from './glsl';
import type { EffectPlugin, FrameInput, PosePoint } from './types';

const body = { category: 'body', models: ['segmenter'], layer: 'person' } as const;

// --- Aura ------------------------------------------------------------------------------------------

const OUTLINE = `${PRELUDE}
void main() { o = vec4(texture(person, uv).a); }`;
const GLOW = `${PRELUDE}
uniform sampler2D from;
uniform vec2 stride;
void main() {
  float sum = 0.0;
  for (int i = -8; i <= 8; i++) sum += texture(from, uv + float(i) * stride).r * exp(-float(i * i) / 28.0);
  o = vec4(sum / 9.3);
}`;
const AURA = `${PRELUDE}
uniform sampler2D from;
uniform vec3 tint;
void main() {
  vec2 p = square(uv);
  // The glow is read from a little below, more so where the noise is high: flames that rise.
  float lick = fbm(vec2(p.x * 7.0, p.y * 5.0 + time * 1.1));
  float near = texture(from, uv + vec2((lick - 0.5) * 0.03, lick * 0.06)).r;
  float edge = texture(from, uv).r;
  float fire = smoothstep(0.02, 0.75, near) * (0.55 + 0.9 * lick) * (0.92 + 0.08 * sin(time * 5.0));
  vec3 glow = tint * fire * 1.25 + (tint * 0.5 + 0.5) * smoothstep(0.25, 0.7, edge) * 0.55;
  vec3 c = texture(scene, uv).rgb;
  o = vec4(1.0 - (1.0 - c) * (1.0 - clamp(glow, 0.0, 1.0) * amount), 1.0);
}`;
const aura: EffectPlugin = {
  ...body,
  id: 'aura',
  name: 'Aura',
  params: { colour: { type: 'colour', label: 'Colour', default: '#8b5cf6' } },
  voice: ['aura', 'glow'],
  shaders: [OUTLINE, GLOW, AURA],
  create() {
    let work: Target[] = [];
    return {
      render(f) {
        const { gpu } = f;
        const [w, h] = [Math.round(f.width / 8), Math.round(f.height / 8)];
        work = gpu.targets(work, 2, w, h, gpu.R8);
        const [a, b] = work as [Target, Target];
        gpu.pass(OUTLINE, a, { person: f.person }, {});
        gpu.pass(GLOW, b, { from: a.tex }, { stride: [1 / w, 0] });
        gpu.pass(GLOW, a, { from: b.tex }, { stride: [0, 1 / h] });
        f.draw(AURA, { tint: rgb(f.params.colour) }, { from: a.tex });
      },
      dispose: (gpu: Gpu) => gpu.release(work),
    };
  },
};

// --- Clones and echo -------------------------------------------------------------------------------

const COPIES = 4;
const DOUBLES = `${PRELUDE}
uniform sampler2D past0, past1, past2, past3;
uniform vec4 shifts, sizes, alphas;
vec3 lay(vec3 under, sampler2D past, float shift, float k, float alpha) {
  // Shrunk towards the bottom of the picture, where the person is cut off.
  vec2 at = vec2((uv.x - 0.5 - shift) / k + 0.5, 1.0 - (1.0 - uv.y) / k);
  if (at.x < 0.0 || at.x > 1.0 || at.y < 0.0) return under;
  vec4 c = texture(past, at);
  return mix(under, c.rgb, c.a * alpha);
}
void main() {
  vec3 c = texture(scene, uv).rgb;
  c = lay(c, past3, shifts.w, sizes.w, alphas.w);
  c = lay(c, past2, shifts.z, sizes.z, alphas.z);
  c = lay(c, past1, shifts.y, sizes.y, alphas.y);
  c = lay(c, past0, shifts.x, sizes.x, alphas.x);
  o = vec4(c, 1.0);
}`;
/** Draws earlier pictures of the person behind them. */
function doubles(f: FrameInput, copies: { age: number; shift: number; size: number; alpha: number }[]): void {
  const past = f.past();
  const [newest] = past;
  if (!newest) return;
  const all = Array.from({ length: COPIES }, (_, i) => copies[i] ?? { age: 0, shift: 0, size: 1, alpha: 0 });
  const nearest = (age: number): WebGLTexture =>
    past.reduce((best, p) => (Math.abs(p.age - age) < Math.abs(best.age - age) ? p : best), newest).picture;
  f.draw(
    DOUBLES,
    {
      shifts: all.map((c) => c.shift),
      sizes: all.map((c) => c.size),
      alphas: all.map((c) => c.alpha * f.amount),
    },
    Object.fromEntries(all.map((c, i) => [`past${i}`, nearest(c.age)])),
  );
}

const clones: EffectPlugin = {
  ...body,
  id: 'clones',
  name: 'Clones',
  params: {
    count: { type: 'range', label: 'Clones', min: 1, max: 4, step: 1, default: 2 },
    delay: { type: 'range', label: 'Delay', min: 0, max: 0.4, step: 0.1, default: 0.2 },
  },
  voice: ['clone', 'clones', 'clone me', 'cloning'],
  shaders: [DOUBLES],
  create: () => ({
    render(f) {
      const n = Number(f.params.count);
      doubles(
        f,
        Array.from({ length: n }, (_, i) => ({
          age: Number(f.params.delay) * Math.min(i + 1, 2.25),
          // One on each side, the second pair further out and smaller.
          shift: (i % 2 ? 1 : -1) * (i < 2 ? 0.27 : 0.42) * f.amount,
          size: i < 2 ? 0.9 : 0.72,
          alpha: 1,
        })),
      );
    },
  }),
};
const echo: EffectPlugin = {
  ...body,
  id: 'echo',
  name: 'Echo',
  params: { length: { type: 'range', label: 'Length', min: 0.3, max: 0.9, step: 0.1, default: 0.6 } },
  voice: ['echo', 'echoes', 'time trail', 'trails'],
  shaders: [DOUBLES],
  create: () => ({
    render(f) {
      doubles(
        f,
        [1, 2, 3, 4].map((i) => ({
          age: (i / COPIES) * Number(f.params.length),
          shift: 0,
          size: 1,
          alpha: 0.72 - i * 0.14,
        })),
      );
    },
  }),
};

// --- Giant and tiny --------------------------------------------------------------------------------

const RESIZE = `${PRELUDE}
uniform float scale, middle, top;
void main() {
  float k = mix(1.0, scale, smoothstep(0.0, 1.0, amount));
  // Anchored at the bottom, but a giant sinks below it rather than lose their head at the top.
  float sink = max(0.0, min(top, 0.05) - (1.0 - (1.0 - top) * k));
  vec2 at = vec2(middle + (uv.x - middle) / k, 1.0 - (1.0 - uv.y + sink) / k);
  float inside = step(0.0, at.x) * step(at.x, 1.0) * step(0.0, at.y);
  o = texture(person, at) * vec4(1.0, 1.0, 1.0, inside);
}`;
const resize = (
  id: string,
  name: string,
  voice: string[],
  min: number,
  max: number,
  size: number,
): EffectPlugin => ({
  ...body,
  id,
  name,
  voice,
  group: 'size',
  room: true,
  params: { size: { type: 'range', label: 'Size', min, max, step: 0.05, default: size } },
  shaders: [RESIZE],
  create() {
    let middle: number | null = null;
    let top = 0.1;
    return {
      render(f) {
        top += ((f.mask?.head?.[1] ?? top) - top) * Math.min(1, f.dt * 4);
        const now = f.mask ? (f.mask.left + f.mask.right) / 2 : 0.5;
        middle = middle === null ? now : middle + (now - middle) * Math.min(1, f.dt * 4);
        const size = Number(f.params.size);
        f.recut(RESIZE, { scale: size, middle, top });
        // The same sum as in the shader.
        const k = 1 + (size - 1) * f.amount * f.amount * (3 - 2 * f.amount);
        const sink = Math.max(0, Math.min(top, 0.05) - (1 - (1 - top) * k));
        f.moveFace(k, [middle * (1 - k) * (f.width / f.height), 1 - k + sink]);
      },
    };
  },
});

// --- X-ray -----------------------------------------------------------------------------------------

const MAX_BONES = 48;
const BONES = `${PRELUDE}
uniform vec4 bones[${MAX_BONES}];   // both ends, x stretched by the aspect ratio
uniform vec4 widths[${MAX_BONES}];  // width at both ends, brightness
uniform int count;
uniform vec4 skull;                 // middle, half height, tilt
void main() {
  // Bones only show inside the person, and this loop is too costly to run for the whole picture.
  if (texture(person, uv).a < 0.01) { o = vec4(0.0); return; }
  vec2 p = square(uv);
  float light = 0.0;
  for (int i = 0; i < count; i++) {
    vec2 a = bones[i].xy, ab = bones[i].zw - a;
    float k = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
    // Thicker at the joints.
    float j = (k * 2.0 - 1.0) * (k * 2.0 - 1.0);
    float w = mix(widths[i].x, widths[i].y, k) * (1.0 + 0.55 * j * j * j);
    float d = length(p - a - ab * k) / max(w, 1e-4);
    // Dense at the edges, like a hollow tube on a real x-ray.
    light = max(light, widths[i].z * smoothstep(1.0, 0.75, d) * mix(0.72, 1.0, smoothstep(0.2, 0.8, d)));
  }
  if (skull.z > 0.0) {
    vec2 q = mat2(cos(skull.w), -sin(skull.w), sin(skull.w), cos(skull.w)) * (p - skull.xy) / skull.z;
    float cranium = length((q - vec2(0.0, -0.18)) / vec2(0.78, 0.82));
    float jaw = length((q - vec2(0.0, 0.5)) / vec2(0.5, 0.52));
    float head = smoothstep(1.0, 0.95, min(cranium, jaw)) * mix(0.6, 0.95, smoothstep(0.5, 1.0, min(cranium, jaw)));
    vec2 e = vec2(abs(q.x) - 0.3, q.y - 0.02);
    head *= 1.0 - 0.85 * smoothstep(1.0, 0.8, length(e / vec2(0.2, 0.17)));
    head *= 1.0 - 0.75 * smoothstep(1.0, 0.7, length((q - vec2(0.0, 0.34)) / vec2(0.09, 0.13)));
    float teeth = step(abs(q.x), 0.27) * step(abs(q.y - 0.66), 0.1);
    head = mix(head, 0.95 * step(0.16, abs(fract(q.x * 9.0) - 0.5) * 1.2) * step(0.015, abs(q.y - 0.66)), teeth);
    light = max(light, head);
  }
  o = vec4(light);
}`;
const XRAY = `${PRELUDE}
uniform sampler2D skeleton;
void main() {
  vec4 c = texture(person, uv);
  float flesh = 0.10 + 0.22 * luma(c.rgb);
  float bone = texture(skeleton, uv).r;
  vec3 plate = mix(vec3(0.02, 0.07, 0.13), vec3(0.35, 0.62, 0.80), flesh);
  plate = mix(plate, vec3(0.88, 0.97, 1.0), bone) * (0.97 + 0.03 * sin(time * 40.0));
  o = vec4(mix(c.rgb, plate, amount), c.a);
}`;

/** The bones as line segments, worked out from the 33 landmarks. Exported for its test. */
export function skeleton(
  pose: PosePoint[],
  aspect: number,
): { ends: number[]; widths: number[]; skull: [number, number, number, number] } {
  const ends: number[] = [];
  const widths: number[] = [];
  const at = (i: number): Point => [(pose[i]?.x ?? 0) * aspect, pose[i]?.y ?? 0];
  const sure = (...points: number[]): boolean => points.every((i) => (pose[i]?.visible ?? 0) > 0.35);
  const mix = (a: Point, b: Point, k: number): Point => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
  const bone = (a: Point, b: Point, w: number, w2 = w, light = 0.9): void => {
    if (ends.length >= MAX_BONES * 4) return;
    ends.push(...a, ...b);
    widths.push(w, w2, light, 0);
  };
  const [ls, rs, ear, ear2, nose] = [at(11), at(12), at(7), at(8), at(0)];
  const unit = Math.hypot(ls[0] - rs[0], ls[1] - rs[1]);
  let skull: [number, number, number, number] = [0, 0, 0, 0];
  if (sure(0)) {
    const wide = Math.max(Math.hypot(ear[0] - ear2[0], ear[1] - ear2[1]), unit * 0.3);
    const tilt = Math.atan2(ear[1] - ear2[1], ear[0] - ear2[0]);
    const middle = mix(ear, ear2, 0.5);
    skull = [
      mix(nose, middle, 0.5)[0],
      mix(nose, middle, 0.5)[1],
      wide * 0.72,
      Math.abs(tilt) < 1 ? -tilt : 0,
    ];
  }
  if (sure(11, 12)) {
    const neck = mix(ls, rs, 0.5);
    // Hips are usually below the picture; the model guesses them, or else straight down has to do.
    const hips = sure(23, 24) ? mix(at(23), at(24), 0.5) : ([neck[0], neck[1] + unit * 1.35] as Point);
    const w = unit * 0.035;
    bone(ls, neck, w * 0.8);
    bone(rs, neck, w * 0.8);
    if (skull[2]) bone([mix(neck, nose, 0.55)[0], mix(neck, nose, 0.55)[1]], neck, w * 1.3);
    bone(neck, hips, w * 1.5, w * 2);
    for (let i = 0; i < 7; i++) {
      const k = 0.06 + i * 0.085;
      const from = mix(neck, hips, k);
      for (const shoulder of [ls, rs]) {
        const out = (shoulder[0] - neck[0]) * (0.62 + 0.3 * Math.sin(((i + 1.5) / 8) * Math.PI));
        const side: Point = [from[0] + out, from[1] + unit * 0.02];
        bone(from, side, w * 0.55, w * 0.55, 0.62);
        bone(side, [from[0] + out * 0.25, from[1] + unit * 0.13], w * 0.5, w * 0.4, 0.5);
      }
    }
    for (const [s, e, h] of [
      [11, 13, 15],
      [12, 14, 16],
    ] as const) {
      if (!sure(s, e)) continue;
      bone(at(s), at(e), w * 1.15);
      if (!sure(h)) continue;
      const [x, y] = [at(h)[0] - at(e)[0], at(h)[1] - at(e)[1]];
      const n = Math.hypot(x, y) || 1;
      const off: Point = [(-y / n) * w * 0.9, (x / n) * w * 0.9];
      for (const side of [1, -1])
        bone(
          [at(e)[0] + off[0] * side, at(e)[1] + off[1] * side],
          [at(h)[0] + off[0] * side, at(h)[1] + off[1] * side],
          w * 0.6,
        );
      // Little finger, index finger and thumb.
      for (const f of [h + 2, h + 4, h + 6]) if (sure(f)) bone(at(h), at(f), w * 0.5, w * 0.4, 0.8);
    }
    if (sure(23, 24)) {
      bone(at(23), at(24), w * 2.4, w * 2.4, 0.75);
      for (const [h, k, f] of [
        [23, 25, 27],
        [24, 26, 28],
      ] as const) {
        if (sure(k)) bone(at(h), at(k), w * 1.4);
        if (sure(k, f)) bone(at(k), at(f), w * 1.1);
      }
    }
  }
  return { ends, widths, skull };
}
const xray: EffectPlugin = {
  ...body,
  id: 'xray',
  name: 'X-ray',
  models: ['segmenter', 'pose'],
  params: {},
  voice: ['x ray', 'xray', 'skeleton'],
  shaders: [BONES, XRAY],
  create() {
    let work: Target[] = [];
    return {
      render(f) {
        const { gpu } = f;
        work = gpu.targets(work, 1, f.width >> 1, f.height >> 1, gpu.R8);
        const [t] = work as [Target];
        const aspect = f.width / f.height;
        const { ends, widths, skull } = f.pose
          ? skeleton(f.pose, aspect)
          : { ends: [], widths: [], skull: [0, 0, 0, 0] };
        const fill = (from: number[]): Float32Array => {
          const all = new Float32Array(MAX_BONES * 4);
          all.set(from);
          return all;
        };
        gpu.pass(
          BONES,
          t,
          { person: f.person },
          {
            bones: { vec4s: fill(ends) },
            widths: { vec4s: fill(widths) },
            count: { int: ends.length / 4 },
            skull,
            aspect,
          },
        );
        f.recut(XRAY, {}, { skeleton: t.tex });
      },
      dispose: (gpu: Gpu) => gpu.release(work),
    };
  },
};

export const BODY: readonly EffectPlugin[] = [
  resize('giant', 'Giant', ['giant', 'big', 'huge'], 1.2, 2.2, 1.6),
  resize('tiny', 'Tiny', ['tiny', 'small', 'shrink'], 0.25, 0.8, 0.45),
  xray,
  aura,
  clones,
  echo,
];
