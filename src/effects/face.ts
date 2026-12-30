import type { Box, Gpu, Mesh, Target, Uniforms } from '../gl/gpu';
import type { Point } from '../shared/ml-protocol';
import { CANONICAL, landmark, onHead, TRIANGLES, type Face, type Vec3 } from './face-pose';
import { PRELUDE, POINT_FRAGMENT_PRELUDE, POINT_PRELUDE, rgb } from './glsl';
import { prop, PROP_SIZES } from './props';
import type { EffectPlugin, FrameInput, Params } from './types';

const base = { category: 'face', models: ['face'] } as const;
/** Laptop cameras see about 40 degrees from top to bottom: this is the distance of a head of scale 1. */
const FOCAL = 1.37;

// --- Drawing on the head ---------------------------------------------------------------------------

/** Puts centimetres on the head, or landmarks, into the picture. Shared by everything solid. */
const HEAD_VIEW = `
uniform vec3 right, up, front, origin;
uniform float scale, aspect;
vec4 view(vec3 p, float back) {
  // Things nearer than the face are larger, and things behind it smaller. The landmarks lie in the plane
  // where this changes nothing.
  float away = (p.z - origin.z) / scale;
  float distance = ${FOCAL} / scale;
  vec2 at = origin.xy + (p.xy - origin.xy) * (distance - 4.5) / max(5.0, distance + away);
  return vec4(at.x / aspect * 2.0 - 1.0, at.y * 2.0 - 1.0, clamp((away + back) / 45.0, -0.99, 0.99), 1.0);
}
vec3 onHead(vec3 p) { return origin + scale * (right * p.x + up * p.y + front * p.z); }
vec3 turned(vec3 n) { return right * n.x + up * n.y + front * n.z; }`;
const PROP_VERTEX = `#version 300 es
precision highp float;
layout(location = 0) in vec3 place;
layout(location = 1) in vec3 normal;
layout(location = 2) in vec3 colour;
layout(location = 3) in float gloss;
uniform vec3 dye;
out vec3 n, c, on;
out float shine;
${HEAD_VIEW}
void main() {
  gl_Position = view(onHead(place), 0.0);
  n = turned(normal);
  c = colour.r < 0.0 ? dye * -colour : colour;
  shine = gloss;
  on = place;
}`;
/** Light like in a room: from above and a little from the left, as bright as the face itself. */
const LIGHT = `
uniform sampler2D frame;
uniform vec3 origin;
uniform float aspect;
vec3 lit(vec3 c, vec3 n, float gloss) {
  n = normalize(n);
  if (n.z > 0.0) n = -n;
  float room = dot(textureLod(frame, vec2(origin.x / aspect, origin.y), 6.0).rgb, vec3(0.3, 0.59, 0.11));
  float level = clamp(0.4 + room * 1.15, 0.45, 1.2);
  float key = max(0.0, dot(n, normalize(vec3(-0.45, -0.75, -0.6))));
  float sky = 0.5 - 0.5 * n.y;
  vec3 h = normalize(vec3(-0.45, -0.75, -1.6));
  float spark = pow(max(0.0, dot(n, h)), mix(8.0, 60.0, gloss)) * gloss;
  float rim = pow(1.0 + n.z, 3.0) * 0.16 * gloss;
  return (c * (0.34 + 0.3 * sky + 0.62 * key) + spark * 0.65 + rim) * level;
}`;
const PROP_FRAGMENT = `#version 300 es
precision highp float;
in vec3 n, c, on;
in float shine;
out vec4 o;
${LIGHT}
void main() { o = vec4(clamp(lit(c, n, shine), 0.0, 1.0), 1.0); }`;
const GLASS_FRAGMENT = `#version 300 es
precision highp float;
in vec3 n, c, on;
in float shine;
out vec4 o;
uniform float dark, turn;
${LIGHT}
void main() {
  // Two slanted reflections that slide over the glass as the head turns.
  float s = on.x + on.y * 0.7 + turn * 14.0;
  float glare = smoothstep(0.0, 0.25, sin(s * 0.9)) * 0.5 + smoothstep(0.85, 1.0, sin(s * 0.9 + 2.1));
  float a = mix(0.10, mix(0.97, 0.8, smoothstep(3.5, 0.0, on.y)), dark);
  vec3 tint = mix(vec3(0.85, 0.93, 1.0), c, dark);
  float light = glare * mix(0.10, 0.13, dark) * (0.4 + 0.6 * smoothstep(-0.5, 4.0, on.y));
  o = vec4(clamp(tint * a * mix(0.9, 1.0, dark) + light, 0.0, 1.0), clamp(a + light, 0.0, 1.0));
}`;
/** Nothing is painted: it only hides what is behind the face. */
const NOTHING = `#version 300 es
precision mediump float;
out vec4 o;
void main() { o = vec4(0.0); }`;
const FACE_VERTEX = `#version 300 es
precision highp float;
layout(location = 0) in vec3 place;
layout(location = 1) in vec3 model;
layout(location = 2) in vec3 normal;
layout(location = 3) in float inner;
uniform float back;
out vec3 n, on;
out float skin;
${HEAD_VIEW}
void main() {
  gl_Position = view(place, back);
  gl_Position.xy = vec2(place.x / aspect, place.y) * 2.0 - 1.0;
  n = turned(normal);
  on = model;
  skin = inner;
}`;

const SKULL: { middle: Vec3; radius: Vec3 } = { middle: [0, 2.6, -4.6], radius: [7.8, 9.7, 9] };
function skull(): Float32Array {
  const out: number[] = [];
  const [U, V] = [16, 10];
  const at = (i: number, j: number): void => {
    const [a, b] = [(i / U) * 2 * Math.PI, (j / V - 0.5) * Math.PI];
    const n: Vec3 = [Math.cos(a) * Math.cos(b), Math.sin(b), Math.sin(a) * Math.cos(b)];
    out.push(...n.map((v, k) => SKULL.middle[k]! + v * SKULL.radius[k]!), ...n, 0, 0, 0, 0);
  };
  for (let i = 0; i < U; i++)
    for (let j = 0; j < V; j++) {
      const corners = [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 0],
        [1, 1],
        [0, 1],
      ] as const;
      for (const [di, dj] of corners) at(i + di, j + dj);
    }
  return Float32Array.from(out);
}
/** Per landmark, from the model's face: place, normal, and 0 at the outline of the face, 1 inside. */
function modelStream(): Float32Array {
  const n = CANONICAL.length / 3;
  const out = new Float32Array(n * 7);
  const sides = new Map<string, number>();
  for (let t = 0; t < TRIANGLES.length; t += 3) {
    const [a, b, c] = [TRIANGLES[t]!, TRIANGLES[t + 1]!, TRIANGLES[t + 2]!];
    const p = (i: number, k: number): number => CANONICAL[i * 3 + k]!;
    const [u, v] = [[0, 1, 2].map((k) => p(b, k) - p(a, k)), [0, 1, 2].map((k) => p(c, k) - p(a, k))] as [
      Vec3,
      Vec3,
    ];
    const normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    for (const i of [a, b, c]) for (let k = 0; k < 3; k++) out[i * 7 + 3 + k]! += normal[k]!;
    for (const [x, y] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      const key = x < y ? `${x},${y}` : `${y},${x}`;
      sides.set(key, (sides.get(key) ?? 0) + 1);
    }
  }
  const edge = new Set(
    [...sides].filter(([, count]) => count === 1).flatMap(([key]) => key.split(',').map(Number)),
  );
  for (let i = 0; i < n; i++) {
    const at = i * 7;
    out.set(CANONICAL.subarray(i * 3, i * 3 + 3), at);
    const length = Math.hypot(out[at + 3]!, out[at + 4]!, out[at + 5]!) || 1;
    for (let k = 3; k < 6; k++) out[at + k]! /= length;
    out[at + 6] = edge.has(i) ? 0 : 1;
  }
  return out;
}

/** What the graphics chip keeps for face effects, shared by all that are on. */
class Kit {
  readonly face: Mesh;
  readonly skull: Mesh;
  private readonly props = new Map<string, { solid: Mesh; glass: Mesh | null; box: Vec3[] }>();
  private work: Target[] = [];
  private shows: Float32Array | null = null;

  constructor(readonly gpu: Gpu) {
    this.face = gpu.mesh(
      [
        { data: new Float32Array(CANONICAL.length), sizes: [3] },
        { data: modelStream(), sizes: [3, 3, 1] },
      ],
      TRIANGLES,
    );
    this.skull = gpu.mesh([{ data: skull(), sizes: PROP_SIZES }]);
  }

  /** The landmarks of this frame. */
  follow(f: Face): void {
    if (this.shows === f.points) return;
    this.shows = f.points;
    this.gpu.remesh(this.face, 0, f.points.subarray(0, CANONICAL.length));
  }

  prop(id: string): { solid: Mesh; glass: Mesh | null; box: Vec3[] } {
    let found = this.props.get(id);
    if (!found) {
      const { solid, glass } = prop(id);
      const [low, high] = [
        [Infinity, Infinity, Infinity],
        [-Infinity, -Infinity, -Infinity],
      ];
      for (let i = 0; i < solid.length; i += 10)
        for (let k = 0; k < 3; k++) {
          low[k] = Math.min(low[k]!, solid[i + k]!);
          high[k] = Math.max(high[k]!, solid[i + k]!);
        }
      const box = Array.from(
        { length: 8 },
        (_, i) => [0, 1, 2].map((k) => ((i >> k) & 1 ? high : low)[k]!) as Vec3,
      );
      const mesh = (data: Float32Array): Mesh => this.gpu.mesh([{ data, sizes: PROP_SIZES }]);
      this.props.set(id, (found = { solid: mesh(solid), glass: glass ? mesh(glass) : null, box }));
    }
    return found;
  }

  target(w: number, h: number): Target {
    this.work = this.gpu.targets(this.work, 1, w, h, this.gpu.RGBA8);
    return this.work[0]!;
  }
}
const kits = new WeakMap<Gpu, Kit>();
function kitOf(f: FrameInput, face: Face): Kit {
  let kit = kits.get(f.gpu);
  if (!kit) kits.set(f.gpu, (kit = new Kit(f.gpu)));
  kit.follow(face);
  return kit;
}
const headUniforms = (f: FrameInput, { pose }: Face): Uniforms => ({
  right: pose.right,
  up: pose.up,
  front: pose.front,
  origin: pose.origin,
  scale: pose.scale,
  aspect: f.width / f.height,
});

/** The part of the picture around these points, or null if none of it is in view. */
export function around(points: Vec3[], width: number, height: number, pad: number): Box | null {
  const xs = points.map(([x]) => x * height);
  const ys = points.map(([, y]) => y * height);
  const x0 = Math.max(0, Math.floor(Math.min(...xs) - pad));
  const y0 = Math.max(0, Math.floor(Math.min(...ys) - pad));
  const x1 = Math.min(width, Math.ceil(Math.max(...xs) + pad));
  const y1 = Math.min(height, Math.ceil(Math.max(...ys) + pad));
  return x1 > x0 && y1 > y0 ? [x0, y0, x1 - x0, y1 - y0] : null;
}

const WEAR: EffectPlugin['shaders'] = [
  [PROP_VERTEX, PROP_FRAGMENT],
  [PROP_VERTEX, GLASS_FRAGMENT],
  [PROP_VERTEX, NOTHING],
  [FACE_VERTEX, NOTHING],
];
function wear(f: FrameInput, id: string, colour: Vec3, dark = 0): void {
  const { face, gpu } = f;
  if (!face || face.shown <= 0) return;
  const kit = kitOf(f, face);
  const { solid, glass, box } = kit.prop(id);
  // Generous, because perspective makes near corners larger.
  const part = around(
    box.map((p) => onHead(face.pose, p)),
    f.width,
    f.height,
    face.pose.scale * f.height * 3,
  );
  if (!part) return;
  const head = headUniforms(f, face);
  const out = kit.target(f.width, f.height);
  gpu.stage(out, part, (to) => {
    // The own nose may touch the glasses, so the face gives way a little.
    gpu.triangles(FACE_VERTEX, NOTHING, kit.face, to, 'depth', { ...head, back: 0.45 });
    gpu.triangles(PROP_VERTEX, NOTHING, kit.skull, to, 'depth', head);
    const look = { ...head, dye: colour };
    gpu.triangles(PROP_VERTEX, PROP_FRAGMENT, solid, to, 'colour', look, { frame: f.frame });
    if (glass)
      gpu.triangles(
        PROP_VERTEX,
        GLASS_FRAGMENT,
        glass,
        to,
        'glass',
        { ...look, dark, turn: face.pose.front[0] + face.pose.front[1] * 0.5 },
        { frame: f.frame },
      );
  });
  f.lay(out.tex, part);
}

const worn = (
  id: string,
  name: string,
  voice: string[],
  o: { group?: string; colour?: string; dark?: number },
): EffectPlugin => ({
  ...base,
  id,
  name,
  voice,
  layer: 'face',
  ...(o.group ? { group: o.group } : {}),
  params: o.colour ? { colour: { type: 'colour', label: 'Colour', default: o.colour } } : {},
  shaders: WEAR,
  create: () => ({ render: (f) => wear(f, id, rgb(f.params.colour), o.dark) }),
});

// --- Mask ------------------------------------------------------------------------------------------

const MASK = `#version 300 es
precision highp float;
in vec3 n, on;
in float skin;
out vec4 o;
uniform vec3 dye;
uniform int fox;
${LIGHT}
float oval(vec2 p, vec2 at, vec2 r) { return length((p - at) / r); }
void main() {
  // The left half is like the right one.
  vec2 p = vec2(abs(on.x), on.y);
  vec2 e = p - vec2(3.2, 2.55);
  // Almond-shaped holes, a little slanted.
  e.y -= e.x * 0.12;
  float hole = length(e / vec2(2.35, 1.15 + 0.12 * e.x));
  float soft = fwidth(on.y) + 1e-4;
  float a, line;
  vec3 c;
  float gloss = 0.35;
  if (fox == 1) {
    float low = -2.2 - 0.02 * p.x * p.x;
    a = smoothstep(-soft, soft, p.y - low + 0.8 * smoothstep(3.0, 0.0, p.x) ) * smoothstep(0.02, 0.2, skin);
    vec3 fur = mix(vec3(0.93, 0.42, 0.10), vec3(0.98, 0.58, 0.18), smoothstep(0.0, 8.0, p.y));
    float cheek = smoothstep(0.1, -0.1, p.y - (0.4 + 0.10 * p.x + 0.9 * smoothstep(5.0, 7.5, p.x)));
    c = mix(fur, vec3(0.98, 0.95, 0.90), cheek * smoothstep(1.0, 1.4, p.x));
    c = mix(c, vec3(0.98, 0.95, 0.90), smoothstep(1.05, 0.95, oval(p, vec2(2.9, 5.6), vec2(1.5, 0.65))));
    float nose = oval(vec2(p.x, on.y), vec2(0.0, -0.6), vec2(1.35, 1.0));
    c = mix(c, vec3(0.10, 0.08, 0.09), smoothstep(1.05, 0.95, nose));
    c = mix(c, vec3(0.16, 0.08, 0.05), smoothstep(1.55, 1.35, hole));
    gloss = 0.15 + 0.6 * smoothstep(1.05, 0.95, nose);
  } else {
    // Two rounded lobes that meet over the nose, with a point at each temple.
    vec2 q = p - vec2(3.4, 2.75);
    float lobe = length(q / vec2(4.2, 2.6 + 0.16 * q.x));
    float bridge = length((p - vec2(0.0, 2.7)) / vec2(2.6, 1.9));
    float wing = length((p - vec2(6.4, 4.2)) / vec2(2.0, 1.5));
    float d = min(min(lobe, bridge), wing);
    a = smoothstep(1.0 + soft * 0.5, 1.0 - soft * 0.5, d);
    c = dye * (0.85 + 0.3 * smoothstep(1.0, 4.5, p.y));
    c = mix(c, dye * 0.45, smoothstep(0.93, 0.97, d));
    c = mix(c, dye * 0.45, smoothstep(1.2, 1.12, hole));
  }
  a *= smoothstep(1.0 - soft * 0.6, 1.0 + soft * 0.6, hole);
  if (a < 0.004) discard;
  o = vec4(clamp(lit(c, n, gloss), 0.0, 1.0) * a, a);
}`;
const mask: EffectPlugin = {
  ...base,
  id: 'mask',
  name: 'Mask',
  voice: ['mask', 'hero mask', 'fox mask'],
  group: 'mask',
  layer: 'face',
  params: {
    style: {
      type: 'choice',
      label: 'Mask',
      options: [
        ['hero', 'Hero'],
        ['fox', 'Fox'],
      ],
      default: 'hero',
    },
    colour: { type: 'colour', label: 'Colour of the hero mask', default: '#d81f36' },
  },
  shaders: [
    [FACE_VERTEX, MASK],
    [PROP_VERTEX, NOTHING],
  ],
  create: () => ({
    render(f) {
      const { face, gpu } = f;
      if (!face || face.shown <= 0) return;
      const kit = kitOf(f, face);
      const part = around(outline(face), f.width, f.height, 4);
      if (!part) return;
      const out = kit.target(f.width, f.height);
      const head = headUniforms(f, face);
      gpu.stage(out, part, (to) =>
        gpu.triangles(
          FACE_VERTEX,
          MASK,
          kit.face,
          to,
          'colour',
          { ...head, back: 0, dye: rgb(f.params.colour), fox: { int: f.params.style === 'fox' ? 1 : 0 } },
          { frame: f.frame },
        ),
      );
      f.lay(out.tex, part);
    },
  }),
};
/** Forehead, chin and sides, which bound the face from every side. */
const outline = (f: Face): Vec3[] =>
  [10, 109, 338, 54, 284, 127, 356, 234, 454, 132, 361, 172, 397, 152, 148, 377, 4].map((i) =>
    landmark(f, i),
  );

// --- Beauty, big eyes and big head -----------------------------------------------------------------

/** Red: how much is skin, away from eyes, brows and lips. Green: how much of the added light falls on it. */
const SKIN = `#version 300 es
precision highp float;
in vec3 n, on;
in float skin;
out vec4 o;
uniform vec3 lamp;
float outside(vec2 p, vec2 at, vec2 r) { return smoothstep(0.85, 1.35, length((p - at) / r)); }
void main() {
  vec2 p = vec2(abs(on.x), on.y);
  float w = smoothstep(0.0, 0.9, skin);
  float detail = outside(p, vec2(3.2, 2.5), vec2(2.4, 1.3)) * outside(p, vec2(3.6, 4.8), vec2(3.0, 0.9))
    * outside(p, vec2(0.0, -4.2), vec2(2.9, 1.5)) * outside(p, vec2(0.8, -1.9), vec2(1.1, 0.5));
  float light = 0.35 + 0.65 * max(0.0, dot(normalize(n), lamp));
  o = vec4(w * detail, w * light, 0.0, 1.0);
}`;
const BEAUTY = `${PRELUDE}
uniform sampler2D picture, area;
uniform float power, smoothing, light, reach;
void main() {
  vec4 now = texture(picture, uv);
  vec2 w = texture(area, uv).rg;
  if (w.r + w.g < 0.004) { o = now; return; }
  vec3 c = now.rgb;
  // An average of the neighbours that look alike: pores go and edges stay.
  vec3 sum = c;
  float all = 1.0;
  for (int i = 0; i < 14; i++) {
    float a = float(i) * 2.399963, r = sqrt((float(i) + 0.7) / 14.0) * reach;
    vec3 s = texture(picture, uv + vec2(cos(a) / aspect, sin(a)) * r).rgb;
    vec3 d = s - c;
    float k = exp(-dot(d, d) * 90.0);
    sum += s * k;
    all += k;
  }
  // A little of the fine grain is kept, or skin looks like plastic.
  c = mix(c, sum / all, w.r * smoothing * 0.85 * power);
  float glow = w.g * light * power;
  c = mix(c, 1.0 - (1.0 - c) * (1.0 - c * vec3(1.0, 0.96, 0.9)), glow * 0.75);
  o = vec4(c, now.a);
}`;
const LAMPS: Record<string, Vec3> = {
  front: [0, -0.25, -1],
  left: [-0.8, -0.35, -0.6],
  right: [0.8, -0.35, -0.6],
};
const beauty: EffectPlugin = {
  ...base,
  id: 'beauty',
  name: 'Touch-up',
  voice: ['touch up', 'beauty', 'smooth skin'],
  layer: 'face',
  params: {
    smooth: { type: 'range', label: 'Smooth skin', min: 0, max: 1, step: 0.05, default: 0.5 },
    light: { type: 'range', label: 'Light', min: 0, max: 1, step: 0.05, default: 0.35 },
    from: {
      type: 'choice',
      label: 'Light from',
      options: [
        ['front', 'The front'],
        ['left', 'The left of the picture'],
        ['right', 'The right of the picture'],
      ],
      default: 'front',
    },
  },
  shaders: [[FACE_VERTEX, SKIN], BEAUTY],
  create() {
    let work: Target[] = [];
    return {
      render(f) {
        const { face, gpu } = f;
        if (!face || face.shown <= 0) return;
        const kit = kitOf(f, face);
        work = gpu.targets(work, 1, f.width >> 2, f.height >> 2, gpu.RGBA8);
        const [area] = work as [Target];
        gpu.clear(area);
        const lamp = LAMPS[String(f.params.from)] ?? LAMPS.front!;
        const length = Math.hypot(...lamp);
        gpu.triangles(FACE_VERTEX, SKIN, kit.face, area, 'flat', {
          ...headUniforms(f, face),
          back: 0,
          lamp: lamp.map((v) => v / length),
        });
        f.retouch(
          BEAUTY,
          {
            smoothing: Number(f.params.smooth),
            light: Number(f.params.light),
            reach: face.pose.scale * 0.55,
          },
          { area: area.tex },
        );
      },
      dispose: (gpu) => gpu.release(work),
    };
  },
};

const BIG_EYES = `${PRELUDE}
uniform sampler2D picture;
uniform float power, wider;
uniform vec4 eyes;    // middles, x stretched
uniform vec2 radius;
void main() {
  vec2 p = square(uv);
  vec2 at = p;
  for (int i = 0; i < 2; i++) {
    vec2 d = p - (i == 0 ? eyes.xy : eyes.zw);
    float r = dot(d, d) / ((i == 0 ? radius.x : radius.y) * (i == 0 ? radius.x : radius.y));
    // Grows most in the middle and not at all at the edge, so nothing tears.
    if (r < 1.0) at -= d * wider * power * (1.0 - r) * (1.0 - r);
  }
  o = texture(picture, vec2(at.x / aspect, at.y));
}`;
/** Outer and inner corner of the eye on the left of the picture, then of the other one. */
const EYES = [
  [33, 133],
  [263, 362],
] as const;
const middle = (a: Vec3, b: Vec3): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const bigEyes: EffectPlugin = {
  ...base,
  id: 'bigeyes',
  name: 'Anime eyes',
  voice: ['big eyes', 'anime eyes', 'anime'],
  layer: 'face',
  params: { size: { type: 'range', label: 'Size', min: 0.2, max: 0.65, step: 0.05, default: 0.45 } },
  shaders: [BIG_EYES],
  create: () => ({
    render(f) {
      const { face } = f;
      if (!face || face.shown <= 0) return;
      const at = EYES.map(([a, b]) => middle(landmark(face, a), landmark(face, b)));
      // The eye on the far side of a turned head looks narrow, so the size comes from the head.
      const reach = face.pose.scale * 3.5;
      const wide = EYES.map(([a, b]) =>
        Math.min(
          1,
          Math.hypot(
            landmark(face, a)[0] - landmark(face, b)[0],
            landmark(face, a)[1] - landmark(face, b)[1],
          ) /
            (face.pose.scale * 2.2),
        ),
      );
      f.retouch(BIG_EYES, {
        eyes: at.flat(),
        radius: wide.map((w) => reach * w),
        wider: Number(f.params.size),
      });
    },
  }),
};

const BIG_HEAD = `${PRELUDE}
uniform vec2 chin, axis;     // x stretched; axis points up along the head
uniform float scale, neck, sink;
void main() {
  vec2 p = square(uv) - chin;
  // 1 on the head, 0 on the shoulders, and in between over the length of the neck.
  vec2 q = p - vec2(0.0, sink);
  float high = dot(q, axis), side = abs(dot(q, vec2(-axis.y, axis.x)));
  float on = smoothstep(-neck, 0.0, high);
  // The shoulders keep their shape.
  on *= 1.0 - smoothstep(0.0, neck * 0.35, -high) * smoothstep(neck * 1.3, neck * 2.6, side);
  vec2 from = chin + (p - vec2(0.0, sink * on)) / mix(1.0, scale, on);
  from.x /= aspect;
  float inside = step(0.0, from.x) * step(from.x, 1.0) * step(0.0, from.y) * step(from.y, 1.0);
  o = texture(person, from) * vec4(1.0, 1.0, 1.0, inside);
}`;
const bigHead: EffectPlugin = {
  ...base,
  id: 'bighead',
  name: 'Big head',
  voice: ['big head', 'giant head', 'huge head'],
  models: ['segmenter', 'face'],
  layer: 'person',
  room: true,
  params: { size: { type: 'range', label: 'Size', min: 1.1, max: 2, step: 0.05, default: 1.5 } },
  shaders: [BIG_HEAD],
  create() {
    let sink = 0;
    let k = 1;
    return {
      render(f) {
        const { face } = f;
        // Without a face the head shrinks back.
        const wanted = face ? 1 + (Number(f.params.size) - 1) * f.amount : 1;
        k += (wanted - k) * Math.min(1, f.dt * 12);
        if (!face) return;
        const [x, y] = landmark(face, 152);
        const chin: Point = [x, y - face.pose.scale];
        const top = onHead(face.pose, [0, 13, -3])[1];
        const low = Math.max(0, Math.min(top, 0.03) - (chin[1] + (top - chin[1]) * k));
        sink += (Math.min(low, 0.3) - sink) * Math.min(1, f.dt * 6);
        const [ux, uy] = face.pose.up;
        const length = Math.hypot(ux, uy) || 1;
        f.recut(BIG_HEAD, {
          chin,
          axis: [ux / length, uy / length],
          scale: k,
          neck: face.pose.scale * 4.5 + sink,
          sink,
        });
        f.moveFace(k, [chin[0] * (1 - k), chin[1] * (1 - k) + sink]);
      },
    };
  },
};

// --- Fire, lasers, sparkles and surprise -----------------------------------------------------------

const PUFFS = 420;
const FIRE_VERTEX = `${POINT_PRELUDE}
uniform float now, scale;
uniform vec2 mouth, span;  // when the breath began and ended
uniform vec3 blow;
void main() {
  float id = float(gl_VertexID);
  vec4 r = vec4(hash(vec2(id, 1.0)), hash(vec2(id, 2.0)), hash(vec2(id, 3.0)), hash(vec2(id, 4.0)));
  float life = 0.55 + 0.4 * r.x;
  float turns = now / life + r.y;
  float k = fract(turns);
  float born = now - k * life;
  if (born < span.x || born > span.y) { hide(); return; }
  float seed = mod(floor(turns), 97.0);
  vec2 s = vec2(hash(vec2(id, seed + 5.0)), hash(vec2(id, seed + 11.0))) - 0.5;
  float way = 1.0 - pow(1.0 - k, 1.7);
  // The flame widens, rises at its end, and grows as it comes nearer.
  float near = 1.0 + way * 1.1 * max(0.0, -blow.z);
  vec2 p = blow.xy * way * scale * 46.0 * near;
  p += s * scale * (1.2 + 17.0 * way) * near;
  p.y -= k * k * scale * 11.0;
  float px = scale * size.y * (1.6 + 13.0 * sqrt(k)) * near * (0.75 + 0.5 * r.z);
  vec3 hot = mix(vec3(1.0, 0.93, 0.62), vec3(1.0, 0.52, 0.10), smoothstep(0.0, 0.35, k));
  hot = mix(hot, vec3(0.62, 0.10, 0.02), smoothstep(0.35, 1.0, k));
  float a = smoothstep(0.0, 0.05, k) * pow(1.0 - k, 1.2) * mix(0.42, 0.17, smoothstep(0.0, 0.3, k));
  put(mouth + vec2(p.x / aspect, p.y), px, vec4(hot, a * amount));
  kind = r.w * 60.0;
  turn = r.w * 6.28 + k * (r.z - 0.5) * 4.0;
}`;
const FIRE_FRAGMENT = `${POINT_FRAGMENT_PRELUDE}
float h2(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
float n2(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h2(i), h2(i + vec2(1, 0)), f.x), mix(h2(i + vec2(0, 1)), h2(i + vec2(1, 1)), f.x), f.y);
}
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  p = mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * p;
  float ragged = n2(p * 2.6 + kind) * 0.65 + n2(p * 5.5 + kind) * 0.35;
  float a = smoothstep(1.0, 0.15, length(p) + (ragged - 0.35) * 0.75);
  o = vec4(colour.rgb, colour.a * a);
}`;
/** Where the lips part, and out of the mouth. */
function mouthOf(face: Face): { at: Vec3; blow: Vec3 } {
  const [a, b] = [landmark(face, 13), landmark(face, 14)];
  const { front, up } = face.pose;
  // Slightly down: a flame straight at the camera would cover the face.
  const blow = front.map((v, k) => v - 0.38 * up[k]!) as Vec3;
  const length = Math.hypot(...blow);
  return {
    at: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2],
    blow: blow.map((v) => v / length) as Vec3,
  };
}
const share = (f: FrameInput, [x, y]: readonly number[]): Point => [(x! * f.height) / f.width, y!];
const always = (p: Params): boolean => p.when === 'always';

const fire: EffectPlugin = {
  ...base,
  id: 'fire',
  name: 'Fire breath',
  voice: ['fire breath', 'breathe fire', 'dragon'],
  layer: 'foreground',
  params: {
    when: {
      type: 'choice',
      label: 'Breathe fire',
      options: [
        ['mouth', 'While my mouth is open'],
        ['always', 'All the time'],
      ],
      default: 'mouth',
    },
  },
  shaders: [[FIRE_VERTEX, FIRE_FRAGMENT]],
  create() {
    let span = [Infinity, -Infinity] as [number, number];
    let burning = false;
    return {
      render(f) {
        const { face } = f;
        const open = face?.expressions.jaw ?? 0;
        const wanted = face !== null && (always(f.params) || open > (burning ? 0.3 : 0.5));
        if (wanted && !burning) span = [f.t, Infinity];
        else if (!wanted && burning) span[1] = f.t;
        burning = wanted;
        // The last flames are still on their way when the mouth closes.
        if (!face || face.shown <= 0 || f.t > span[1] + 1) return;
        const { at, blow } = mouthOf(face);
        f.points(
          FIRE_VERTEX,
          FIRE_FRAGMENT,
          PUFFS * Math.max(0.5, f.particles),
          {
            mouth: share(f, at),
            blow,
            scale: face.pose.scale,
            now: f.t,
            span: [span[0], Math.min(1e6, span[1])],
            amount: f.amount * face.shown * (f.particles < 0.5 ? 1.5 : 1),
          },
          true,
        );
      },
    };
  },
};

const LASERS = `${PRELUDE}
uniform vec4 eyes, aims;  // x stretched
uniform vec2 power;
uniform float width;
uniform vec3 tint;
vec3 beam(vec2 p, vec2 from, vec2 aim, float k) {
  vec2 d = p - from;
  float along = dot(d, aim), off = abs(dot(d, vec2(-aim.y, aim.x)));
  float w = width * (1.0 + max(0.0, along) * 1.6);
  float on = smoothstep(-0.4, 0.4, along / width);
  float hum = 0.88 + 0.12 * sin(along * 90.0 - time * 60.0) * sin(time * 47.0);
  vec3 c = tint * (exp(-off * off / (w * w * 3.0)) * 1.5 + exp(-off / (w * 7.0)) * 0.32) * on * hum;
  c += vec3(1.0, 0.9, 0.85) * exp(-off * off / (w * w * 0.22)) * on;
  // The glow of the eye itself.
  float r = length(d) / width;
  c += tint * exp(-r * r * 0.05) * 0.8 + vec3(1.0) * exp(-r * r * 0.5);
  return c * k;
}
void main() {
  vec2 p = square(uv);
  vec3 c = texture(scene, uv).rgb;
  vec3 light = beam(p, eyes.xy, aims.xy, power.x) + beam(p, eyes.zw, aims.zw, power.y);
  o = vec4(1.0 - (1.0 - c) * exp(-light * amount * 1.35), 1.0);
}`;
/** Which way the beams of both eyes run across the picture. */
export function aim(face: Face, aspect: number): [Point, Point] {
  const { front, right, up, scale } = face.pose;
  // How far the iris is from the middle of the eye, in centimetres on the face.
  const look = [0, 0];
  for (const [i, [a, b]] of EYES.entries()) {
    const iris = landmark(face, i ? 473 : 468);
    const [p, q] = [landmark(face, a), landmark(face, b)];
    const d = iris.map((v, k) => v - (p[k]! + q[k]!) / 2);
    look[0]! += d.reduce((s, v, k) => s + v * right[k]!, 0) / scale / 2;
    look[1]! += d.reduce((s, v, k) => s + v * up[k]!, 0) / scale / 2;
  }
  // An eyeball has a radius of 1.2 cm. The iris sits a little above the line between the corners.
  const gaze = front.map((v, k) => v + 0.7 * look[0]! * right[k]! + 0.7 * (look[1]! - 0.1) * up[k]!);
  return [468, 473].map((i): Point => {
    const [x, y] = landmark(face, i);
    // A beam towards the camera leaves the picture away from its middle; this keeps it from vanishing.
    const v: Point = [gaze[0]! + (x - aspect / 2) * 0.35, gaze[1]! + (y - 0.35) * 0.35 + 0.16];
    const length = Math.hypot(...v) || 1;
    return [v[0] / length, v[1] / length];
  }) as [Point, Point];
}
const lasers: EffectPlugin = {
  ...base,
  id: 'lasers',
  name: 'Laser eyes',
  voice: ['lasers', 'laser', 'laser eyes', 'eye lasers'],
  layer: 'foreground',
  params: { colour: { type: 'colour', label: 'Colour', default: '#ff2222' } },
  shaders: [LASERS],
  create() {
    let steady: number[] | null = null;
    return {
      render(f) {
        const { face } = f;
        if (!face || face.shown <= 0) return void (steady = null);
        const wanted = aim(face, f.width / f.height).flat();
        // Small movements of the eyes swing a long beam a lot.
        const before: number[] = steady ?? wanted;
        steady = before.map((v, i) => v + (wanted[i]! - v) * Math.min(1, f.dt * 14));
        const { blinkLeft, blinkRight } = face.expressions;
        const open = (blink: number): number => face.shown * Math.min(1, Math.max(0, (0.75 - blink) * 4));
        const eyes = [...landmark(face, 468).slice(0, 2), ...landmark(face, 473).slice(0, 2)];
        const aims = [steady.slice(0, 2), steady.slice(2)].flatMap(([x, y]) => {
          const length = Math.hypot(x!, y!) || 1;
          return [x! / length, y! / length];
        });
        f.draw(LASERS, {
          eyes,
          aims,
          // The person's right eye is on the left of the picture.
          power: [open(blinkRight), open(blinkLeft)],
          width: face.pose.scale * 0.42,
          tint: rgb(f.params.colour),
        });
      },
    };
  },
};

const STARS = 46;
const STAR_VERTEX = `${POINT_PRELUDE}
uniform float now, scale;
uniform vec2 at, span;
void main() {
  float id = float(gl_VertexID);
  float life = 0.7 + 0.6 * hash(vec2(id, 1.0));
  float turns = now / life + hash(vec2(id, 2.0));
  float k = fract(turns), n = mod(floor(turns), 89.0);
  float born = now - k * life;
  if (born < span.x || born > span.y) { hide(); return; }
  float a = hash(vec2(id, n + 3.0)) * 6.283;
  float r = 8.5 + 8.0 * hash(vec2(id, n + 7.0)) + 3.0 * k;
  vec2 p = vec2(cos(a) * r, sin(a) * r * 1.15 - 2.0 * k) * scale;
  float big = 1.0 + 2.6 * pow(hash(vec2(id, n + 9.0)), 2.0);
  float s = sin(k * 3.1416);
  put(at + vec2(p.x / aspect, p.y), scale * size.y * 2.1 * big * s, vec4(0, 0, 0, s * amount));
  float h = hash(vec2(id, n + 13.0));
  colour.rgb = h < 0.5 ? vec3(1.0, 0.85, 0.35) : h < 0.8 ? vec3(1.0) : vec3(1.0, 0.6, 0.8);
  turn = k * 1.2;
  kind = 0.0;
}`;
const STAR_FRAGMENT = `${POINT_FRAGMENT_PRELUDE}
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  p = abs(mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * p);
  // Four thin rays round a bright middle.
  float ray = max(0.0, 1.0 - (p.x + p.y) * 1.0) * exp(-min(p.x, p.y) * 11.0);
  float core = exp(-dot(p, p) * 22.0);
  o = vec4(mix(colour.rgb, vec3(1.0), core), colour.a * clamp(ray * 1.3 + core, 0.0, 1.0));
}`;
const sparkles: EffectPlugin = {
  ...base,
  id: 'sparkles',
  name: 'Smile sparkles',
  voice: ['sparkles', 'smile sparkles', 'sparkle'],
  layer: 'foreground',
  params: {
    when: {
      type: 'choice',
      label: 'Sparkle',
      options: [
        ['smile', 'While I smile'],
        ['always', 'All the time'],
      ],
      default: 'smile',
    },
  },
  shaders: [[STAR_VERTEX, STAR_FRAGMENT]],
  create() {
    let span = [Infinity, -Infinity] as [number, number];
    let shining = false;
    return {
      render(f) {
        const { face } = f;
        const wanted = face !== null && (always(f.params) || face.expressions.smile > (shining ? 0.3 : 0.5));
        if (wanted && !shining) span = [f.t, Infinity];
        else if (!wanted && shining) span[1] = f.t;
        shining = wanted;
        if (!face || face.shown <= 0 || f.t > span[1] + 1.4) return;
        f.points(
          STAR_VERTEX,
          STAR_FRAGMENT,
          STARS,
          {
            at: share(f, onHead(face.pose, [0, 1, 0])),
            scale: face.pose.scale,
            now: f.t,
            span: [span[0], Math.min(1e6, span[1])],
            amount: f.amount * face.shown,
          },
          true,
        );
      },
    };
  },
};

const SURPRISE_S = 1.8;
const surprise: EffectPlugin = {
  ...base,
  id: 'surprise',
  name: 'Surprise ?!',
  voice: ['surprise', 'question mark', 'surprised'],
  layer: 'foreground',
  seconds: SURPRISE_S,
  params: { text: { type: 'text', label: 'Text', maxLength: 6, default: '?!' } },
  shaders: [],
  create: () => ({
    render(f) {
      const { face } = f;
      const p = f.picture({
        kind: 'text',
        text: String(f.params.text) || '?!',
        colour: '#ffd60a',
        style: 'big',
      });
      if (!face || !p) return;
      // Pops up a little too large, settles, and shakes for a moment.
      const k = Math.min(1, f.t / 0.28);
      const pop = k < 1 ? 1.25 * Math.sin((k * Math.PI) / 2) ** 0.8 : 1 + 0.25 * Math.exp(-(f.t - 0.28) * 14);
      const [x, y] = onHead(face.pose, [7.5, 13, 0]);
      const size = Math.min(0.3, face.pose.scale * 8) * pop;
      const at = share(f, [x, Math.max(size * 0.55, y)]);
      const shake = Math.sin(f.t * 38) * 0.12 * Math.exp(-f.t * 3.5);
      const over = Math.min(1, Math.max(0, (SURPRISE_S - 0.25 - f.t) / 0.2));
      f.sprite(p, at, size, 0.14 + shake, f.amount * face.shown * over);
    },
  }),
};

// --- Framing ---------------------------------------------------------------------------------------

const CROP = `${PRELUDE}
uniform vec2 middle;
uniform float zoom;
void main() { o = vec4(texture(scene, middle + (uv - 0.5) / zoom).rgb, 1.0); }`;
/** A crop of the picture that follows the face like a calm camera operator. Exported for its test. */
export class Framing {
  middle: Point = [0.5, 0.5];
  zoom = 1;
  private goal: { at: Point; zoom: number } = { at: [0.5, 0.5], zoom: 1 };
  private speed = [0, 0, 0];

  /** `face`: middle and height, as fractions of the picture; null = show everything. */
  update(face: { at: Point; height: number } | null, close: number, dt: number): void {
    const wanted = face
      ? {
          // The face sits a little above the middle.
          at: [face.at[0], face.at[1] + face.height * 0.35] as Point,
          zoom: Math.min(2.2, Math.max(1, close / Math.max(0.05, face.height))),
        }
      : { at: [0.5, 0.5] as Point, zoom: 1 };
    const { goal } = this;
    const off = Math.hypot(wanted.at[0] - goal.at[0], wanted.at[1] - goal.at[1]) * goal.zoom;
    // Nodding and small shifts do not move the picture.
    if (off > 0.07 || Math.abs(wanted.zoom / goal.zoom - 1) > 0.12 || !face) this.goal = wanted;
    // A spring without overshoot.
    const pull = 2.6;
    const step = (value: number, to: number, i: number): number => {
      this.speed[i]! += (pull * pull * (to - value) - 2 * pull * this.speed[i]!) * dt;
      return value + this.speed[i]! * dt;
    };
    this.zoom = Math.max(1, step(this.zoom, this.goal.zoom, 2));
    const free = 0.5 / this.zoom;
    const keep = (v: number): number => Math.min(1 - free, Math.max(free, v));
    this.middle = [step(this.middle[0], this.goal.at[0], 0), step(this.middle[1], this.goal.at[1], 1)];
    this.shown = [keep(this.middle[0]), keep(this.middle[1])];
  }
  /** The middle of what is shown, which never leaves the picture. */
  shown: Point = [0.5, 0.5];
}
const framing: EffectPlugin = {
  ...base,
  id: 'framing',
  name: 'Auto-framing',
  voice: ['framing', 'auto framing', 'follow my face', 'zoom'],
  layer: 'post',
  params: {
    close: {
      type: 'range',
      label: 'How close',
      min: 0.25,
      max: 0.6,
      step: 0.05,
      default: 0.4,
    },
  },
  shaders: [CROP],
  create() {
    const camera = new Framing();
    return {
      render(f) {
        const { face } = f;
        // Following somebody invisible would show others where they are.
        const [x, y] = face ? share(f, onHead(face.pose, [0, 0, 0])) : [0.5, 0.5];
        camera.update(
          face && face.shown > 0.9 ? { at: [x, y], height: face.pose.scale * 17.6 } : null,
          Number(f.params.close),
          Math.min(0.05, f.dt),
        );
        const zoom = 1 + (camera.zoom - 1) * f.amount;
        const free = 0.5 / zoom;
        f.draw(CROP, {
          zoom,
          middle: camera.shown.map((v) => Math.min(1 - free, Math.max(free, 0.5 + (v - 0.5) * f.amount))),
        });
      },
    };
  },
};

/** In drawing order: skin first, then what is worn on it. */
export const FACE: readonly EffectPlugin[] = [
  beauty,
  bigEyes,
  mask,
  worn('moustache', 'Moustache', ['moustache', 'mustache'], { colour: '#3b2417' }),
  worn('glasses', 'Glasses', ['glasses', 'spectacles', 'specs'], { group: 'eyewear', colour: '#22242b' }),
  worn('sunglasses', 'Sunglasses', ['sunglasses', 'sun glasses', 'shades'], {
    group: 'eyewear',
    colour: '#15161a',
    dark: 1,
  }),
  worn('tophat', 'Top hat', ['hat', 'top hat'], { group: 'hat', colour: '#24242c' }),
  worn('crown', 'Crown', ['crown', 'king', 'queen'], { group: 'hat' }),
  worn('partyhat', 'Party hat', ['party hat', 'birthday hat'], { group: 'hat' }),
  worn('wizardhat', 'Wizard hat', ['wizard hat', 'witch hat'], { group: 'hat', colour: '#4c2f9e' }),
  worn('catears', 'Cat ears', ['cat ears', 'cat', 'kitty'], { group: 'hat', colour: '#2b2b33' }),
  bigHead,
  sparkles,
  fire,
  lasers,
  surprise,
  framing,
];
