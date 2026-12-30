import type { Gpu, Mesh, Target } from '../gl/gpu';
import type { Point } from '../shared/ml-protocol';
import { POINT_FRAGMENT_PRELUDE, POINT_PRELUDE, PRELUDE, rgb } from './glsl';
import { batches, middleOf, pieces, type Line } from './drawing';
import { Energy, handSize, isFist, middle } from './hands';
import type { EffectPlugin } from './types';

// --- Particles: worked out from time alone, so they need no memory and look the same every frame ----

const CONFETTI_V = `${POINT_PRELUDE}
void main() {
  float i = float(gl_VertexID);
  float r = hash(vec2(i, 1.0)), s = hash(vec2(i, 2.0)), u = hash(vec2(i, 3.0));
  float age = time - r * 0.9;
  if (age < 0.0) { hide(); return; }
  // Shot from both lower corners; the air stops it quickly and then it flutters down.
  float side = mod(i, 2.0) * 2.0 - 1.0;
  vec2 speed = vec2(-side * (0.5 + 1.9 * s), -(1.9 + 1.9 * u));
  float drag = 2.2;
  float k = (1.0 - exp(-drag * age)) / drag;
  vec2 at = vec2(0.5 + side * 0.55, 1.05) + speed * vec2(1.0 / aspect * 1.4, 1.0) * k;
  at.y += 0.24 * age * age / (1.0 + age * 0.5);
  at.x += 0.02 * sin(age * 4.0 + i) * min(1.0, age);
  if (at.y > 1.1) { hide(); return; }
  kind = s;
  turn = i + age * (3.0 + 5.0 * u);
  put(at, size.y * (0.018 + 0.016 * u), vec4(mix(hue(hash(vec2(i, 5.0))), vec3(1), 0.15), amount));
}`;
const CONFETTI_F = `${POINT_FRAGMENT_PRELUDE}
void main() {
  vec2 p = gl_PointCoord - 0.5;
  p = mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * p;
  // Seen from the side a turning paper gets narrow and darker.
  float face = cos(turn * 1.7);
  p.y /= max(0.12, abs(face));
  bool inside = kind > 0.6 ? length(p) < 0.33 : abs(p.x) < 0.38 && abs(p.y) < 0.24;
  if (!inside) discard;
  o = vec4(colour.rgb * (0.72 + 0.28 * face), colour.a);
}`;

const SHELLS = 7;
const FIREWORK_V = `${POINT_PRELUDE}
uniform float each;
void main() {
  float i = float(gl_VertexID);
  float shell = floor(i / each), n = i - shell * each;
  float start = shell * 0.75 + 0.3 * hash(vec2(shell, 1.0));
  vec2 top = vec2(0.14 + 0.72 * fract(shell * 0.618 + 0.1), 0.16 + 0.24 * hash(vec2(shell, 3.0)));
  float age = time - start;
  const float RISE = 0.7;
  kind = 0.0;
  turn = 0.0;
  if (age < 0.0) { hide(); return; }
  vec3 tint = hue(hash(vec2(shell, 4.0)));
  if (age < RISE) {
    // The rocket and its tail.
    float back = n / each * 0.25;
    float k = max(0.0, age / RISE - back);
    k = 1.0 - (1.0 - k) * (1.0 - k);
    vec2 at = vec2(top.x + (hash(vec2(n, 8.0)) - 0.5) * 0.006 * back * 20.0, mix(1.05, top.y, k));
    put(at, size.y * 0.007 * (1.0 - back * 3.0), vec4(1.0, 0.85, 0.6, (1.0 - back * 4.0) * 0.6 * amount));
    return;
  }
  age -= RISE;
  if (age > 1.7) { hide(); return; }
  // Points spread evenly over a sphere, seen from the front.
  float z = 1.0 - 2.0 * (n + 0.5) / each, a = n * 2.39996;
  vec2 way = vec2(cos(a), sin(a)) * sqrt(1.0 - z * z);
  float reach = (0.26 + 0.12 * hash(vec2(shell, 6.0))) * (1.0 - exp(-3.2 * age)) * (0.92 + 0.16 * hash(vec2(n, shell)));
  vec2 at = top + way * reach * vec2(1.0 / aspect, 1.0) + vec2(0.0, 0.10 * age * age);
  float fade = 1.0 - smoothstep(0.7, 1.7, age);
  fade *= age > 0.8 ? 0.5 + 0.5 * step(0.4, hash(vec2(n, floor(time * 18.0)))) : 1.0;
  put(at, size.y * mix(0.026, 0.012, smoothstep(0.0, 1.2, age)), vec4(mix(tint, vec3(1), exp(-age * 9.0) * 0.8), fade * amount));
}`;
const DOT_F = `${POINT_FRAGMENT_PRELUDE}
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  o = vec4(colour.rgb, colour.a * min(1.0, 1.8 * smoothstep(1.0, 0.1, d)));
  o.rgb = mix(o.rgb, vec3(1), smoothstep(0.35, 0.0, d) * 0.7);
}`;

const HEART_V = `${POINT_PRELUDE}
uniform vec3 tint;
void main() {
  float i = float(gl_VertexID);
  float r = hash(vec2(i, 1.0)), s = hash(vec2(i, 2.0));
  float age = (time - r * 3.2) / (2.6 + s);
  if (age < 0.0 || age > 1.0) { hide(); return; }
  float x = hash(vec2(i, 3.0));
  vec2 at = vec2(x + 0.025 * sin(age * 9.0 + i), 1.1 - 1.15 * age);
  kind = s;
  turn = 0.3 * sin(age * 7.0 + i * 2.0);
  float grow = smoothstep(0.0, 0.12, age);
  put(at, size.y * (0.05 + 0.09 * s) * grow, vec4(mix(tint, vec3(1.0, 0.75, 0.85), hash(vec2(i, 4.0)) * 0.5), 0.92 * amount * (1.0 - smoothstep(0.65, 1.0, age))));
}`;
const HEART_F = `${POINT_FRAGMENT_PRELUDE}
void main() {
  // Points on a target are stored upside down, so up is towards larger y here.
  vec2 p = (gl_PointCoord - 0.5) * 2.5;
  p = mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * p;
  p.y += 0.12;
  float a = p.x * p.x + p.y * p.y - 0.62;
  float f = a * a * a - p.x * p.x * p.y * p.y * p.y * 1.0;
  float inside = smoothstep(0.012, -0.012, f);
  float shine = smoothstep(0.35, 0.0, length(p - vec2(-0.38, 0.42)));
  o = vec4(mix(colour.rgb, vec3(1), shine * 0.6) * (0.85 + 0.2 * p.y), colour.a * inside);
}`;

const once = { category: 'gesture', models: [], layer: 'foreground' } as const;
const confetti: EffectPlugin = {
  ...once,
  id: 'confetti',
  name: 'Confetti',
  seconds: 5.5,
  params: { amount: { type: 'range', label: 'Amount', min: 0.3, max: 2, step: 0.1, default: 1 } },
  voice: ['confetti', 'celebrate', 'party'],
  shaders: [[CONFETTI_V, CONFETTI_F]],
  create: () => ({
    render: (f) => f.points(CONFETTI_V, CONFETTI_F, 420 * Number(f.params.amount) * Math.sqrt(f.particles)),
  }),
};
const fireworks: EffectPlugin = {
  ...once,
  id: 'fireworks',
  name: 'Fireworks',
  seconds: 7.5,
  params: {},
  voice: ['fireworks', 'firework'],
  shaders: [[FIREWORK_V, DOT_F]],
  create: () => ({
    render(f) {
      const each = Math.round(170 * Math.sqrt(f.particles));
      f.points(FIREWORK_V, DOT_F, each * SHELLS, { each });
    },
  }),
};
const hearts: EffectPlugin = {
  ...once,
  id: 'hearts',
  name: 'Hearts',
  seconds: 7,
  params: { colour: { type: 'colour', label: 'Colour', default: '#ff3d6e' } },
  voice: ['hearts', 'love'],
  shaders: [[HEART_V, HEART_F]],
  create: () => ({ render: (f) => f.points(HEART_V, HEART_F, 46, { tint: rgb(f.params.colour) }) }),
};

// --- Air drawing -----------------------------------------------------------------------------------

/** One piece of line with the glow around it: how near the middle of the line each pixel is. */
const STROKE_V = `#version 300 es
precision highp float;
layout(location = 0) in vec4 ends;
layout(location = 1) in vec2 widths;
uniform float aspect;
flat out vec4 piece;
flat out vec2 wide;
out vec2 at;
void main() {
  // Beyond this many widths the glow is too weak to see.
  float reach = max(widths.x, widths.y) * 5.5;
  vec2 d = ends.zw - ends.xy;
  float l = length(d);
  vec2 along = l > 1e-6 ? d / l : vec2(1.0, 0.0);
  int k = gl_VertexID % 6;
  float x = k == 1 || k == 2 || k == 4 ? 1.0 : -1.0, y = k == 2 || k == 4 || k == 5 ? 1.0 : -1.0;
  at = (x < 0.0 ? ends.xy : ends.zw) + reach * (along * x + vec2(-along.y, along.x) * y);
  piece = ends;
  wide = widths;
  // On a target the first row is at the bottom.
  gl_Position = vec4(at.x / aspect * 2.0, at.y * 2.0 - 1.0, 0.0, 1.0);
}`;
const STROKE_F = `#version 300 es
precision highp float;
flat in vec4 piece;
flat in vec2 wide;
in vec2 at;
out vec4 o;
void main() {
  vec2 a = piece.xy, ab = piece.zw - a;
  float k = clamp(dot(at - a, ab) / max(dot(ab, ab), 1e-8), 0.0, 1.0);
  float d = length(at - a - ab * k) / mix(wide.x, wide.y, k);
  o = vec4(max(smoothstep(1.0, 0.75, d), 0.55 * exp(-max(d - 0.6, 0.0) * 0.75)));
}`;
const OVER_INK = `
vec4 over(vec4 old, float ink, vec3 tint) {
  return ink > old.a ? vec4(mix(old.rgb, tint, smoothstep(0.0, 0.15, ink - old.a * 0.6)), ink) : old;
}`;
/** Adds lines of one colour. The page holds colour and, in alpha, how near the middle of a line is. */
const INK = `${PRELUDE}${OVER_INK}
uniform sampler2D page, stroke;
uniform vec3 tint;
void main() { o = over(texture(page, uv), texture(stroke, uv).r, tint); }`;
const NEON = `${PRELUDE}${OVER_INK}
uniform sampler2D page, stroke;
uniform vec3 tint;
/** \`turn\`: from 1, as written, to -1, turned round about \`centre\`. */
uniform float turn, centre;
void main() {
  float x = centre + (uv.x - centre) / (abs(turn) < 0.02 ? 0.02 : turn);
  vec4 d = x < 0.0 || x > 1.0 ? vec4(0) : texture(page, vec2(x, uv.y));
  d = over(d, texture(stroke, uv).r, tint);
  float core = smoothstep(0.75, 1.0, d.a), glow = smoothstep(0.02, 0.6, d.a) * 0.75;
  vec3 c = texture(scene, uv).rgb;
  c = mix(c, d.rgb, glow * 0.45 * amount) + d.rgb * glow * 0.55 * amount;
  o = vec4(mix(c, mix(d.rgb, vec3(1), 0.75), core * amount), 1.0);
}`;
/** Time to turn the drawing round, for others to read it. */
const TURN_S = 0.35;
const draw: EffectPlugin = {
  id: 'draw',
  name: 'Air drawing',
  category: 'gesture',
  models: ['hands'],
  oneHand: true,
  group: 'fingers',
  layer: 'foreground',
  params: {
    colour: { type: 'colour', label: 'Pen', default: '#22d3ee' },
    pen: { type: 'range', label: 'Width', min: 4, max: 20, step: 1, default: 8 },
    readable: { type: 'toggle', label: 'Turn it round for others when I pause', default: true },
    tidy: { type: 'toggle', label: 'Tidy up circles, boxes, arrows, stars and hearts', default: false },
    portal: { type: 'toggle', label: 'Drawing a circle opens the portal', default: false },
    speed: { type: 'toggle', label: 'Quick lines get thinner', default: false },
    pinch: { type: 'toggle', label: 'Write by pinching instead of pointing', default: false },
  },
  voice: ['pen', 'draw', 'air drawing', 'drawing'],
  shaders: [[STROKE_V, STROKE_F], INK, NEON],
  create() {
    let pages: Target[] = [];
    let strokes: Target[] = [];
    let drawn = { version: -1, lines: 0 };
    let live: Line | null = null;
    let turned = 0;
    let centre = 0;
    const stroke = (gpu: Gpu, to: Target, lines: readonly Line[]): void => {
      gpu.clear(to);
      const data = pieces(lines);
      if (!data.length) return;
      const mesh: Mesh = gpu.mesh([{ data, sizes: [4, 2] }]);
      gpu.triangles(STROKE_V, STROKE_F, mesh, to, 'most', { aspect: to.w / to.h });
      gpu.dropMesh(mesh);
    };
    return {
      render(f) {
        const { gpu, drawing } = f;
        const [w, h] = [f.width >> 1, f.height >> 1];
        const before = pages;
        pages = gpu.targets(pages, 2, w, h, gpu.RGBA8);
        strokes = gpu.targets(strokes, 2, w, h, gpu.R8);
        const [one, own] = strokes as [Target, Target];
        if (before !== pages || drawn.version !== drawing.version) {
          for (const p of pages) gpu.clear(p);
          gpu.clear(own);
          live = null;
          drawn = { version: drawing.version, lines: 0 };
        }
        // Only what is new, so a long drawing costs no more than a short one.
        const fresh = drawing.lines.slice(drawn.lines);
        for (const batch of batches(fresh)) {
          const [now, next] = pages as [Target, Target];
          stroke(gpu, one, batch);
          gpu.pass(INK, next, { page: now.tex, stroke: one.tex }, { tint: rgb(batch[0]?.colour) });
          pages.reverse();
        }
        if (fresh.length) centre = middleOf(drawing.lines);
        drawn.lines = drawing.lines.length;
        if (live !== drawing.live) stroke(gpu, own, drawing.live ? [drawing.live] : []);
        live = drawing.live;
        const step = f.dt / TURN_S;
        turned = Math.min(1, Math.max(0, turned + (drawing.turned ? step : -step)));
        f.draw(
          NEON,
          {
            tint: rgb(live?.colour),
            turn: Math.cos(turned * turned * (3 - 2 * turned) * Math.PI),
            centre: centre / (w / h) + 0.5,
          },
          { page: (pages[0] as Target).tex, stroke: own.tex },
        );
      },
      dispose: (gpu: Gpu) => gpu.release([...pages, ...strokes]),
    };
  },
};

// --- Power charge and energy ball ------------------------------------------------------------------

const POWER = `${PRELUDE}
uniform vec4 spots[2];  // middle, size, strength
uniform vec3 tint;
uniform float shake, beam;
void main() {
  vec2 jolt = shake * 0.02 * (vec2(noise(vec2(time * 40.0, 1.0)), noise(vec2(time * 40.0, 9.0))) - 0.5);
  vec3 c = texture(scene, uv + jolt).rgb;
  for (int i = 0; i < 2; i++) {
    float power = spots[i].w;
    if (power <= 0.0) continue;
    vec2 d = square(uv - spots[i].xy);
    float r = length(d) / max(spots[i].z, 1e-3), a = atan(d.y, d.x);
    float plasma = fbm(vec2(cos(a), sin(a)) * 2.0 + vec2(r * 2.0 - time * 3.0, time * 1.5));
    float ball = smoothstep(1.0, 0.2, r + (plasma - 0.5) * 0.5);
    float halo = exp(-r * 1.3) * (0.7 + 0.5 * plasma);
    float arc = noise(vec2(a * 5.0 + floor(time * 14.0) * 7.0, r * 3.0));
    float bolts = smoothstep(0.045, 0.0, abs(arc - 0.5)) * smoothstep(2.6, 0.7, r) * smoothstep(0.3, 0.8, r);
    c += power * amount * (tint * (halo * 1.1 + bolts * 1.2) + mix(tint, vec3(1), 0.7) * ball * 0.95);
  }
  if (beam > 0.0) {
    // Straight at the viewer: a disc that swallows the picture, with rays around it.
    vec2 d = square(uv - spots[0].xy);
    float r = length(d), a = atan(d.y, d.x);
    float reach = 1.6 * sqrt(1.0 - beam);
    float rays = pow(noise(vec2(a * 9.0, time * 9.0)), 2.0);
    float light = beam * (exp(-r * mix(7.0, 1.6, beam)) * 1.5 + rays * smoothstep(1.4, 0.0, r) * 0.9);
    light += beam * exp(-abs(r - reach) * 14.0);
    c += amount * light * mix(tint, vec3(1), 0.55);
  }
  o = vec4(c, 1.0);
}`;
const spots = (list: [Point, number, number][]): { vec4s: Float32Array } => {
  const all = new Float32Array(8);
  list.slice(0, 2).forEach(([at, size, power], i) => all.set([...at, size, power], i * 4));
  return { vec4s: all };
};
const power = { type: 'colour', label: 'Colour', default: '#38bdf8' } as const;
const charge: EffectPlugin = {
  id: 'charge',
  name: 'Power fist',
  category: 'gesture',
  models: ['hands'],
  layer: 'foreground',
  params: { colour: { ...power, default: '#fbbf24' } },
  voice: ['charge', 'power fist', 'power up', 'charge up'],
  shaders: [POWER],
  create() {
    let level = 0;
    let last: [Point, number][] = [];
    return {
      render(f) {
        const aspect = f.width / f.height;
        const fists = f.hands.filter((h) => isFist(h.points, aspect)).slice(0, 2);
        if (fists.length)
          last = fists.map((h) => [middle(h.points), handSize(h.points, aspect) * 1.5] as [Point, number]);
        level = Math.min(1, Math.max(0, level + (fists.length ? f.dt / 1.5 : -f.dt * 3)));
        if (!level) return;
        const pulse = level * (0.85 + 0.15 * Math.sin(f.t * 14));
        f.draw(POWER, {
          spots: spots(last.map(([at, size]) => [at, size * (0.7 + 0.5 * level), pulse])),
          tint: rgb(f.params.colour),
          shake: level > 0.95 ? 0.25 : 0,
          beam: 0,
        });
      },
    };
  },
};
const energy: EffectPlugin = {
  id: 'energy',
  name: 'Energy ball',
  category: 'gesture',
  models: ['hands'],
  layer: 'foreground',
  params: { colour: power },
  voice: ['energy ball', 'energy', 'fire ball', 'fireball'],
  shaders: [POWER],
  create() {
    const e = new Energy();
    return {
      render(f) {
        e.update(
          f.hands.map((h) => h.points),
          f.width / f.height,
          f.dt,
        );
        const { fired, charge: c, at } = e;
        if (fired === null && !c) return;
        const beam = fired === null ? 0 : Math.max(0, 1 - fired / 1.4);
        f.draw(POWER, {
          spots: spots([[at, 0.05 + 0.13 * c, fired === null ? 0.3 + 0.7 * c : 0]]),
          tint: rgb(f.params.colour),
          shake: beam * 2.2,
          beam,
        });
      },
    };
  },
};

// --- Hand raise ------------------------------------------------------------------------------------

const RAISED_AFTER_S = 0.5;
const raise: EffectPlugin = {
  id: 'raise',
  name: 'Raised hand',
  category: 'gesture',
  models: ['pose'],
  layer: 'foreground',
  params: { meet: { type: 'toggle', label: 'Also press Meet’s raise-hand button', default: false } },
  voice: ['raise hand', 'raised hand', 'hand raise'],
  shaders: [],
  create() {
    let held = 0;
    let shown = 0;
    return {
      render(f) {
        const hand = raisedHand(f.pose);
        held = hand ? held + f.dt : Math.max(0, Math.min(held, RAISED_AFTER_S) - f.dt);
        const up = held > RAISED_AFTER_S || (shown > 0 && held > 0);
        shown = Math.min(1, Math.max(0, shown + (up ? f.dt : -f.dt) * 5));
        const p = f.picture({ kind: 'emoji', text: '✋' });
        if (shown && p)
          f.sprite(
            p,
            [0.9, 0.2 - 0.02 * Math.sin(f.t * 5)],
            0.2 * shown,
            0.12 * Math.sin(f.t * 6),
            f.amount * shown,
          );
      },
    };
  },
};
/** Whether a wrist is clearly above its shoulder. */
export function raisedHand(pose: { x: number; y: number; visible: number }[] | null): boolean {
  if (!pose) return false;
  const [l, r] = [pose[11], pose[12]];
  const margin = l && r ? Math.abs(l.x - r.x) * 0.3 : 0.05;
  return [
    [15, 11],
    [16, 12],
  ].some(([w, s]) => {
    const [wrist, shoulder] = [pose[w ?? 0], pose[s ?? 0]];
    return (
      wrist !== undefined &&
      shoulder !== undefined &&
      Math.min(wrist.visible, shoulder.visible) > 0.5 &&
      wrist.y > 0 &&
      wrist.y < shoulder.y - margin
    );
  });
}

export const GESTURES: readonly EffectPlugin[] = [confetti, fireworks, hearts, draw, charge, energy, raise];
