import type { Gpu, Target } from '../gl/gpu';
import { PRELUDE, rgb } from './glsl';
import { BEACH, CITY, FIREPLACE, OCEAN, SYNTHWAVE } from './places';
import type { Effect, EffectPlugin, FrameInput, Layer } from './types';

/** An effect that is one shader over the picture. */
export const shader = (
  fragment: string,
  uniforms: (f: FrameInput, layer: Layer) => Record<string, number | number[] | { int: number }> = () => ({}),
): { shaders: readonly string[]; create: () => Effect } => ({
  shaders: [fragment],
  create: () => ({ render: (f, layer) => f.draw(fragment, uniforms(f, layer)) }),
});

const backdrop = {
  category: 'background',
  models: ['segmenter'],
  layer: 'background',
  group: 'backdrop',
} as const;
const speed = { type: 'range', label: 'Speed', min: 0, max: 2, step: 0.1, default: 1 } as const;

// --- Blur: averages only the background, so the person leaves no halo in it --------------------------

const SHRINK = `${PRELUDE}
void main() {
  float a = texture(person, uv).a;
  o = vec4(texture(scene, uv).rgb, 1.0) * (1.0 - smoothstep(0.0, 0.3, a));
}`;
const SPREAD = `${PRELUDE}
uniform sampler2D from;
uniform vec2 stride;
void main() {
  vec4 sum = vec4(0);
  for (int i = -8; i <= 8; i++) sum += texture(from, uv + float(i) * stride) * exp(-float(i * i) / 28.0);
  o = sum / 8.5;
}`;
const UNFOLD = `${PRELUDE}
uniform sampler2D from;
void main() {
  vec4 s = texture(from, uv);
  vec3 c = texture(scene, uv).rgb;
  o = vec4(mix(c, s.a > 0.004 ? s.rgb / s.a : c, amount), 1.0);
}`;
const blur: EffectPlugin = {
  ...backdrop,
  id: 'blur',
  name: 'Blur',
  params: { strength: { type: 'range', label: 'Strength', min: 0.2, max: 1, step: 0.1, default: 0.6 } },
  voice: ['blur', 'blur background'],
  shaders: [SHRINK, SPREAD, UNFOLD],
  create() {
    let work: Target[] = [];
    return {
      render(f) {
        const { gpu } = f;
        const w = Math.round(f.width / 8) * 2;
        const h = Math.round(f.height / 8) * 2;
        work = gpu.targets(work, 2, w, h, gpu.COLOUR);
        const [a, b] = work as [Target, Target];
        gpu.pass(SHRINK, a, { scene: f.scene, person: f.person }, {});
        // Two rounds: a wide, smooth blur from few samples.
        for (const wide of [0.5, 1.2]) {
          const by = wide * Number(f.params.strength) * 1.8;
          gpu.pass(SPREAD, b, { from: a.tex }, { stride: [by / w, 0] });
          gpu.pass(SPREAD, a, { from: b.tex }, { stride: [0, by / h] });
        }
        f.draw(UNFOLD, {}, { from: a.tex });
      },
      dispose: (gpu: Gpu) => gpu.release(work),
    };
  },
};

// --- The user's own picture or video ---------------------------------------------------------------

const COVER = `${PRELUDE}
uniform sampler2D picture;
uniform float ratio;  // width / height of the picture
void main() {
  // Fills the frame, cutting off what does not fit.
  vec2 fit = ratio > aspect ? vec2(aspect / ratio, 1.0) : vec2(1.0, ratio / aspect);
  o = vec4(mix(texture(scene, uv).rgb, texture(picture, (uv - 0.5) * fit + 0.5).rgb, amount), 1.0);
}`;
const image: EffectPlugin = {
  ...backdrop,
  id: 'image',
  name: 'My picture or video',
  params: {},
  voice: ['picture', 'my picture', 'background picture', 'background video'],
  shaders: [COVER],
  create: () => ({
    render(f) {
      const p = f.backdrop();
      if (p) f.draw(COVER, { ratio: p.width / p.height }, { picture: p.texture(f.t) });
    },
  }),
};

// --- Animated backgrounds ----------------------------------------------------------------------------

const animated = (body: string): string => `${PRELUDE}
uniform float speed;
uniform vec3 tint;
${body}
void main() { o = vec4(mix(texture(scene, uv).rgb, clamp(paint(square(uv - 0.5), time * speed), 0.0, 1.0), amount), 1.0); }`;

const STARS = animated(`
// Two layers are enough for a soft nebula.
float cloud(vec2 q) { return noise(q) * 0.6 + noise(q * 2.1 + 17.0) * 0.3; }
vec3 paint(vec2 p, float t) {
  vec3 c = mix(vec3(0.01, 0.01, 0.04), tint * 0.35, cloud(p * 2.2 + t * 0.02) * cloud(p * 1.3 + 9.0));
  // Flying through layers of stars.
  for (int i = 0; i < 5; i++) {
    float depth = fract(float(i) / 5.0 + t * 0.06);
    vec2 q = p * mix(18.0, 1.5, depth) + float(i) * 31.7;
    vec2 cell = floor(q);
    if (hash(cell + 9.0) < 0.55) continue;
    vec2 at = fract(q) - 0.5 - (vec2(hash(cell), hash(cell + 5.0)) - 0.5) * 0.7;
    float bright = smoothstep(0.0, 0.3, depth) * smoothstep(1.0, 0.85, depth);
    c += bright * mix(vec3(1), vec3(0.7, 0.8, 1.0), hash(cell + 3.0)) * 0.012 / (dot(at, at) * 30.0 + 0.012);
  }
  return c;
}`);
const AURORA = animated(`
vec3 paint(vec2 p, float t) {
  vec3 c = mix(vec3(0.02, 0.05, 0.10), vec3(0.01, 0.01, 0.04), uv.y);
  c += step(0.997, hash(floor(p * 160.0))) * 0.6;
  for (int i = 0; i < 3; i++) {
    float k = float(i);
    float x = p.x * (1.2 + k * 0.4) + k * 4.0;
    float line = -0.18 + k * 0.10 + (fbm(vec2(x + t * 0.10, t * 0.07 + k)) - 0.5) * 0.7;
    float above = line - p.y;
    float curtain = smoothstep(-0.02, 0.03, above) * exp(-max(above, 0.0) * 4.0);
    float rays = 0.55 + 0.45 * noise(vec2(x * 22.0 + t * 0.5, t * 0.3));
    c += curtain * rays * mix(tint, tint.brg, k * 0.35 + above) * 0.9;
  }
  return c;
}`);
const WAVES = animated(`
vec3 paint(vec2 p, float t) {
  vec3 other = tint.gbr;
  vec3 c = mix(tint * 0.25, other * 0.2, uv.y);
  for (int i = 0; i < 6; i++) {
    float k = float(i);
    float y = -0.25 + k * 0.13 + 0.07 * sin(p.x * (2.0 + k * 0.5) + t * (0.4 + k * 0.09) + k * 1.7);
    float d = p.y - y;
    c = mix(c, mix(tint, other, k / 5.0 + 0.2 * sin(t * 0.2)), smoothstep(0.0, 0.006, d) * 0.35);
    c += 0.10 * exp(-abs(d) * 40.0);
  }
  return c;
}`);
const paint = (id: string, name: string, fragment: string, tint: string, voice: string[]): EffectPlugin => ({
  ...backdrop,
  id,
  name,
  voice,
  params: { speed, colour: { type: 'colour', label: 'Colour', default: tint } },
  ...shader(fragment, (f) => ({ speed: Number(f.params.speed), tint: rgb(f.params.colour) })),
});

// --- Portal ----------------------------------------------------------------------------------------

const PORTAL = `${PRELUDE}
uniform vec3 tint;
uniform float radius;
uniform vec2 middle;
void main() {
  vec3 c = texture(scene, uv).rgb;
  vec2 p = square(uv - middle);
  float r = length(p), a = atan(p.y, p.x);
  float edge = radius * amount * (1.0 + 0.05 * sin(a * 7.0 + time * 3.0) + 0.05 * (noise(vec2(a * 3.0, time * 2.0)) - 0.5));
  // log(r) winds the arms into a spiral.
  float arms = fbm(vec2(cos(a + 5.0 * log(r + 0.05) - time * 2.2), sin(a + 5.0 * log(r + 0.05) - time * 2.2)) * 2.5 + time * 0.2);
  vec3 inside = mix(tint * 0.15, tint * 1.5, smoothstep(0.25, 0.85, arms)) + vec3(1) * smoothstep(0.75, 1.0, arms);
  inside = mix(inside, vec3(0.0), smoothstep(0.12, 0.0, r) * 0.8);
  c = mix(c, inside, smoothstep(edge, edge - 0.02, r));
  float rim = exp(-abs(r - edge) * 28.0);
  float sparks = step(0.93, noise(vec2(a * 40.0, r * 60.0 - time * 9.0))) * exp(-abs(r - edge) * 12.0);
  o = vec4(c + (tint * rim * 1.3 + vec3(1.0, 0.9, 0.7) * sparks) * amount, 1.0);
}`;
const portal: EffectPlugin = {
  id: 'portal',
  name: 'Portal',
  category: 'background',
  models: ['segmenter'],
  layer: 'background',
  voice: ['portal', 'open portal'],
  params: {
    size: { type: 'range', label: 'Size', min: 0.2, max: 0.7, step: 0.05, default: 0.45 },
    colour: { type: 'colour', label: 'Colour', default: '#ff8a1f' },
  },
  ...shader(PORTAL, ({ params: { colour, size, x = 0.5, y = 0.5 } }) => ({
    tint: rgb(colour),
    radius: Number(size),
    // Where a circle was drawn in the air.
    middle: [Number(x), Number(y)],
  })),
};

// --- Weather: each can fall behind the person, in front of them, or both ---------------------------

const where = {
  type: 'choice',
  label: 'Where',
  options: [
    ['both', 'Around you'],
    ['behind', 'Behind you'],
    ['front', 'In front of you'],
  ],
  default: 'both',
} as const;
const amount = { type: 'range', label: 'Amount', min: 0.2, max: 1, step: 0.1, default: 0.6 } as const;
const weather = (id: string, name: string, voice: string[], fragment: string): EffectPlugin => ({
  id,
  name,
  voice,
  category: 'background',
  tag: 'weather',
  models: ['segmenter'],
  layer: ({ where: w }) =>
    w === 'front' ? ['foreground'] : w === 'behind' ? ['background'] : ['background', 'foreground'],
  params: { where, strength: amount },
  ...shader(fragment, (f, layer) => ({
    strength: Number(f.params.strength),
    front: layer === 'foreground' ? 1 : 0,
  })),
});
const falling = (body: string): string => `${PRELUDE}
uniform float strength, front;
${body}
void main() {
  vec3 c = texture(scene, uv).rgb;
  o = vec4(mix(c, weathered(c), amount), 1.0);
}`;

const RAIN = falling(`
float streaks(vec2 p, float scale, float fast, float seed) {
  vec2 q = vec2(p.x + p.y * 0.08, p.y) * vec2(scale, scale * 0.09);
  float column = floor(q.x);
  q.y -= time * fast * (0.8 + 0.4 * hash(vec2(column, seed))) + hash(vec2(column, seed + 3.0)) * 10.0;
  float drop = step(1.0 - strength * 0.55, hash(vec2(column, floor(q.y) + seed)));
  float along = fract(q.y);
  float across = abs(fract(q.x) - 0.5);
  return drop * smoothstep(0.16, 0.0, across) * smoothstep(0.35, 0.95, along) * smoothstep(1.0, 0.97, along);
}
// Rings and hops where drops land: along the bottom of the picture and on the person's shoulders.
float splashes(vec2 p) {
  float v = 0.0;
  for (int i = 0; i < 2; i++) {
    vec2 q = p * vec2(16.0, 26.0) + float(i) * 13.3;
    float beat = time * 2.6 + hash(vec2(floor(q.x), float(i))) * 5.0;
    vec2 cell = vec2(floor(q.x), floor(beat));
    vec2 middle = vec2(floor(q.x) + 0.3 + 0.4 * hash(cell), 0.0);
    float age = fract(beat);
    float ground = mix(23.4, 25.4, hash(cell + 2.0)) + float(i) * 13.3;
    vec2 d = (q - vec2(middle.x, ground)) * vec2(1.0, 2.6);
    v += step(1.0 - strength, hash(cell + 7.0)) * smoothstep(0.09, 0.0, abs(length(d) - age * 0.5)) * (1.0 - age);
  }
  return v;
}
vec3 weathered(vec3 c) {
  vec2 p = square(uv);
  float v = front > 0.5
    ? streaks(p, 26.0, 4.2, 1.0) * 0.55 + streaks(p, 44.0, 3.6, 2.0) * 0.4 + splashes(p) * 0.5
    : streaks(p, 70.0, 3.0, 3.0) * 0.35 + streaks(p, 110.0, 2.5, 4.0) * 0.28;
  if (front > 0.5) {
    // The top edge of the person: opaque here, clear a little higher.
    float shoulder = texture(person, uv + vec2(0.0, 0.012)).a * (1.0 - texture(person, uv - vec2(0.0, 0.012)).a);
    v += shoulder * step(1.0 - 0.35 * strength, hash(floor(vec2(p.x * 90.0, time * 14.0)))) * 0.7;
  }
  c = mix(c, c * vec3(0.80, 0.86, 0.96), 0.55 * (1.0 - front));
  return c + vec3(0.75, 0.85, 1.0) * v;
}`);
const SNOW = falling(`
float flakes(vec2 p, float scale, float fast, float seed) {
  vec2 q = p * scale;
  q.y -= time * fast;
  q.x += sin(time * 0.6 + q.y * 0.5 + seed) * 0.5;
  vec2 cell = floor(q);
  if (hash(cell + seed) < 1.0 - strength * 0.75) return 0.0;
  vec2 at = fract(q) - 0.5 - (vec2(hash(cell + 1.0), hash(cell + 2.0)) - 0.5) * 0.6;
  return smoothstep(0.17, 0.05, length(at)) * (0.6 + 0.4 * hash(cell + 4.0));
}
vec3 weathered(vec3 c) {
  vec2 p = square(uv);
  float v = front > 0.5
    ? flakes(p, 9.0, 1.5, 1.0) * 0.9 + flakes(p, 14.0, 1.9, 2.0) * 0.85
    : flakes(p, 24.0, 2.0, 3.0) * 0.8 + flakes(p, 36.0, 2.4, 4.0) * 0.65 + flakes(p, 50.0, 2.8, 5.0) * 0.5;
  c = mix(c, c * vec3(0.90, 0.95, 1.05), 0.5 * (1.0 - front));
  return mix(c, vec3(0.97, 0.98, 1.0), clamp(v, 0.0, 1.0));
}`);
const FOG = falling(`
vec3 weathered(vec3 c) {
  vec2 p = square(uv);
  float thick = fbm(p * vec2(1.6, 3.0) + vec2(time * 0.09, time * 0.02) + front * 20.0)
              + 0.6 * fbm(p * 4.0 - vec2(time * 0.05, 0.0));
  // In front of the person it stays low, so the face can be seen.
  float low = mix(0.75, smoothstep(0.45, 1.1, uv.y), front);
  return mix(c, vec3(0.82, 0.85, 0.89), clamp(thick * low * strength * 1.5, 0.0, 0.92));
}`);

/** Flashes stay well under the three per second that can trigger seizures: one double flash per strike. */
const LIGHTNING = falling(`
float bolt(vec2 p, float seed) {
  float x = (hash(vec2(seed, 1.0)) - 0.5) * aspect * 0.9;
  float bend = (noise(vec2(p.y * 6.0, seed)) - 0.5) * 0.35 + (noise(vec2(p.y * 27.0, seed)) - 0.5) * 0.08;
  float d = abs(p.x - x - bend);
  float reach = step(p.y, 0.55 + 0.4 * hash(vec2(seed, 2.0)));
  return reach * (0.0025 / (d + 0.0015) + 0.02 / (d + 0.06) * 0.6);
}
vec3 weathered(vec3 c) {
  float every = mix(7.0, 3.5, strength);
  float strike = floor(time / every), since = fract(time / every) * every;
  float flash = since < 0.5 ? exp(-since * 9.0) + 0.0 : since < 1.2 ? 0.55 * exp(-(since - 0.5) * 7.0) : 0.0;
  if (front > 0.5) return c * (1.0 + 0.45 * flash) + vec3(0.05, 0.06, 0.10) * flash;
  c *= vec3(0.62, 0.66, 0.78);
  return c + vec3(0.75, 0.8, 1.0) * (flash * 0.35 + bolt(vec2((uv.x - 0.5) * aspect, uv.y), strike) * flash);
}`);

export const BACKGROUND: readonly EffectPlugin[] = [
  blur,
  image,
  paint('stars', 'Starfield', STARS, '#6d5dfc', ['stars', 'starfield', 'space']),
  paint('aurora', 'Aurora', AURORA, '#2ee6a6', ['aurora', 'northern lights']),
  paint('waves', 'Waves', WAVES, '#7c5cff', ['waves', 'gradient waves']),
  paint('synthwave', 'Synthwave', animated(SYNTHWAVE), '#22d3ee', ['synthwave', 'neon sunset', 'eighties']),
  paint('beach', 'Beach sunset', animated(BEACH), '#ffb066', ['beach', 'beach sunset']),
  paint('ocean', 'Under water', animated(OCEAN), '#1c9fb8', ['underwater', 'under water', 'ocean']),
  paint('city', 'City at night', animated(CITY), '#ff7ac6', ['city', 'night city', 'skyline']),
  paint('fireplace', 'Fireplace', animated(FIREPLACE), '#ff8a2b', ['fireplace', 'cozy fire']),
  portal,
  weather('fog', 'Fog', ['fog', 'mist'], FOG),
  weather('lightning', 'Lightning', ['lightning', 'thunder', 'thunderstorm'], LIGHTNING),
  weather('rain', 'Rain', ['rain', 'raining'], RAIN),
  weather('snow', 'Snow', ['snow', 'snowing'], SNOW),
];
