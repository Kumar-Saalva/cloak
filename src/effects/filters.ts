import { shader } from './background';
import { filter, PRELUDE, rgb } from './glsl';
import type { EffectPlugin, ParamSchema } from './types';

const post = (
  id: string,
  name: string,
  voice: string[],
  fragment: string,
  params: ParamSchema = {},
): EffectPlugin => ({
  id,
  name,
  voice,
  params,
  category: 'filter',
  models: [],
  layer: 'post',
  // Number settings reach the shader under their own names, prefixed with p_.
  ...shader(fragment, (f) =>
    Object.fromEntries(
      Object.entries(f.params).map(([k, v]) => [`p_${k}`, typeof v === 'number' ? v : rgb(v)]),
    ),
  ),
});

/** Changes the person only: the shader works on the cut-out. */
const onPerson = (id: string, name: string, voice: string[], colour: string, body: string): EffectPlugin => {
  const fragment = `${PRELUDE}
uniform vec3 tint;
vec4 at(vec2 q) { return texture(person, q); }
${body}
void main() {
  vec4 c = at(uv);
  vec4 n = changed(c);
  o = mix(c, vec4(clamp(n.rgb, 0.0, 1.0), n.a), amount);
}`;
  return {
    id,
    name,
    voice,
    category: 'filter',
    models: ['segmenter'],
    layer: 'person',
    params: { colour: { type: 'colour', label: 'Colour', default: colour } },
    shaders: [fragment],
    create: () => ({ render: (f) => f.recut(fragment, { tint: rgb(f.params.colour) }) }),
  };
};

const hologram = onPerson(
  'hologram',
  'Hologram',
  ['hologram', 'holographic'],
  '#4fc3ff',
  `
vec4 changed(vec4 c) {
  // Now and then a band slips sideways.
  float band = floor(uv.y * 24.0);
  float slip = step(0.97, hash(vec2(band, floor(time * 9.0)))) * 0.02;
  c = at(uv + vec2(slip, 0.0));
  float light = luma(c.rgb);
  float lines = 0.72 + 0.28 * sin(uv.y * size.y * 1.05 - time * 9.0);
  float sweep = exp(-abs(fract(uv.y * 0.8 - time * 0.25) - 0.5) * 16.0);
  float rim = c.a * (1.0 - at(uv + vec2(0.006, 0.0)).a * at(uv - vec2(0.006, 0.0)).a * at(uv - vec2(0.0, 0.01)).a);
  vec3 glow = tint * (0.18 + 1.15 * light) * lines + tint * sweep * 0.35 + (tint + 0.4) * rim;
  return vec4(glow * (0.93 + 0.07 * sin(time * 31.0)), c.a);
}`,
);

const matrix = onPerson(
  'matrix',
  'Matrix',
  ['matrix', 'code rain'],
  '#2bff6a',
  `
vec4 changed(vec4 c) {
  vec2 cells = vec2(aspect * 36.0, 36.0);
  vec2 q = uv * cells, cell = floor(q);
  // Random 5x7 dot patterns read as unknown letters. Each changes about twice a second.
  vec2 dot5 = floor(fract(q) * vec2(6.0, 8.0));
  float letter = floor(time * 2.0 + hash(cell) * 7.0);
  float lit = step(dot5.x, 4.0) * step(dot5.y, 6.0) * step(0.5, hash(dot5 * vec2(1.0, 7.0) + cell * 13.0 + letter));
  float column = hash(vec2(cell.x, 3.0));
  float fall = fract(column + time * (0.25 + 0.35 * column) - cell.y / 36.0 * 1.2);
  float head = smoothstep(0.95, 1.0, fall), trail = pow(fall, 3.0);
  float light = luma(at((cell + 0.5) / cells).rgb);
  vec3 ink = tint * (trail * 0.8 + 0.35 * light + 0.12) + vec3(0.8) * head;
  return vec4(vec3(0.0, 0.05, 0.02) + tint * light * 0.30 + ink * lit * (0.8 + 0.9 * light), c.a);
}`,
);

const EDGES = `
float edges(float reach) {
  vec2 px = reach / size;
  float a = luma(texture(scene, uv + px * vec2(-1, -1)).rgb), b = luma(texture(scene, uv + px * vec2(0, -1)).rgb);
  float c = luma(texture(scene, uv + px * vec2(1, -1)).rgb), d = luma(texture(scene, uv + px * vec2(-1, 0)).rgb);
  float e = luma(texture(scene, uv + px * vec2(1, 0)).rgb), f = luma(texture(scene, uv + px * vec2(-1, 1)).rgb);
  float g = luma(texture(scene, uv + px * vec2(0, 1)).rgb), h = luma(texture(scene, uv + px * vec2(1, 1)).rgb);
  return length(vec2(c + 2.0 * e + h - a - 2.0 * d - f, f + 2.0 * g + h - a - 2.0 * b - c));
}`;

const CARTOON = filter(`${EDGES}
uniform float p_steps;
vec3 filtered(vec3 c) {
  // An edge-keeping average flattens skin and walls into areas.
  vec3 sum = c;
  float total = 1.0;
  for (int i = 0; i < 12; i++) {
    float a = float(i) * 2.399, r = 1.5 + sqrt(float(i)) * 1.9;
    vec3 n = texture(scene, uv + vec2(cos(a), sin(a)) * r / size).rgb;
    float w = exp(-dot(n - c, n - c) * 45.0);
    sum += n * w;
    total += w;
  }
  c = sum / total;
  float light = max(luma(c), 0.02);
  float level = light * p_steps;
  float flat_ = (floor(level) + smoothstep(0.35, 0.65, fract(level))) / p_steps + 0.06;
  c = mix(vec3(flat_), c / light * flat_, 1.45);
  return c * (1.0 - smoothstep(0.22, 0.5, edges(1.3)));
}`);
const SKETCH = filter(`${EDGES}
vec3 filtered(vec3 c) {
  float light = luma(c);
  float line = smoothstep(0.06, 0.45, edges(1.2));
  vec2 p = uv * size;
  float grain = noise(p * 0.9) * 0.25;
  float hatch = smoothstep(0.35, 0.0, light) * smoothstep(0.35, 0.65, 0.5 + 0.5 * sin((p.x + p.y) * 0.9 + grain * 6.0))
              + smoothstep(0.55, 0.15, light) * 0.6 * smoothstep(0.45, 0.8, 0.5 + 0.5 * sin((p.x - p.y) * 0.8 + grain * 6.0));
  float paper = 0.97 - 0.05 * noise(p * 0.35);
  return vec3(paper, paper * 0.99, paper * 0.95) * (1.0 - clamp(line * (0.75 + grain) + hatch * 0.35, 0.0, 0.92));
}`);
const PIXEL = filter(`
uniform float p_blocks;
vec3 filtered(vec3 c) {
  vec2 n = vec2(floor(p_blocks * aspect), p_blocks);
  vec2 cell = floor(uv * n);
  c = vec3(0);
  for (int y = 0; y < 3; y++) for (int x = 0; x < 3; x++) c += texture(scene, (cell + (vec2(x, y) + 0.5) / 3.0) / n).rgb / 9.0;
  // Four-by-four ordered dither between the colours of an old console.
  const int BAYER[16] = int[16](0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5);
  ivec2 i = ivec2(cell) & 3;
  int m = BAYER[i.y * 4 + i.x];
  c = (c - 0.5) * 1.15 + 0.52;
  return floor(c * 7.0 + 0.5 + ((float(m) + 0.5) / 16.0 - 0.5) * 0.55) / 7.0;
}`);
const THERMAL = filter(`
vec3 filtered(vec3 c) {
  vec2 px = 2.0 / size;
  float v = (luma(c) + luma(texture(scene, uv + px).rgb) + luma(texture(scene, uv - px).rgb)) / 3.0;
  v = clamp(v * 1.15 + 0.04 * (noise(uv * size * 0.3 + time * 20.0) - 0.5), 0.0, 1.0);
  vec3 a = mix(vec3(0.02, 0.0, 0.15), vec3(0.35, 0.0, 0.6), smoothstep(0.0, 0.25, v));
  a = mix(a, vec3(0.9, 0.12, 0.25), smoothstep(0.25, 0.5, v));
  a = mix(a, vec3(1.0, 0.65, 0.05), smoothstep(0.5, 0.75, v));
  return mix(a, vec3(1.0, 1.0, 0.85), smoothstep(0.75, 1.0, v));
}`);
const NIGHT = filter(`
vec3 filtered(vec3 c) {
  float v = pow(luma(c), 0.65) * 1.15;
  v += (hash(floor(uv * size / 2.0) + fract(time * 7.0) * 91.0) - 0.5) * 0.22;
  v *= 0.9 + 0.1 * sin(uv.y * size.y * 0.8);
  float d = length(square(uv - 0.5));
  return vec3(0.12, 1.0, 0.28) * v * smoothstep(0.95, 0.42, d);
}`);
const GLITCH = filter(`
uniform float p_strength;
vec3 filtered(vec3 c) {
  float beat = floor(time * 11.0);
  float burst = step(0.55, hash(vec2(beat, 1.0)));
  float band = floor(uv.y * (6.0 + 30.0 * hash(vec2(beat, 2.0))));
  float slide = (hash(vec2(band, beat)) - 0.5) * 0.18 * step(0.72, hash(vec2(band, beat + 5.0))) * burst * p_strength;
  float split = (0.004 + 0.014 * burst) * p_strength;
  vec2 at = vec2(uv.x + slide, uv.y);
  c = vec3(texture(scene, at + vec2(split, 0)).r, texture(scene, at).g, texture(scene, at - vec2(split, 0)).b);
  vec2 block = floor(uv * vec2(14.0, 9.0));
  float bad = step(0.985 - 0.02 * p_strength, hash(block + beat)) * burst;
  return mix(c, c.brg * 1.3, bad) + 0.05 * p_strength * sin(uv.y * size.y * 2.0);
}`);
const VHS = filter(`
vec3 filtered(vec3 c) {
  float y = uv.y;
  float wobble = (noise(vec2(y * 40.0, time * 6.0)) - 0.5) * 0.004;
  float roll = fract(time * 0.11);
  float tear = smoothstep(0.035, 0.0, abs(y - roll));
  wobble += tear * (noise(vec2(y * 300.0, time * 50.0)) - 0.5) * 0.09;
  // The bottom lines of a tape bend away.
  wobble += smoothstep(0.965, 1.0, y) * (0.04 + 0.03 * noise(vec2(time * 30.0, y * 90.0)));
  vec2 at = vec2(uv.x + wobble, y);
  float light = luma(texture(scene, at).rgb);
  vec3 smear = vec3(0);
  for (int i = 0; i < 6; i++) smear += texture(scene, at + vec2(float(i) * 0.0035 - 0.002, 0.002)).rgb / 6.0;
  c = vec3(light) + (smear - luma(smear)) * 1.25;
  c += (hash(uv * size + fract(time) * 71.0) - 0.5) * 0.10;
  c += tear * step(0.6, noise(vec2(uv.x * 90.0, time * 60.0 + y * 200.0))) * 0.5;
  c *= 0.94 + 0.06 * sin(y * size.y * 3.1416);
  return (c - 0.5) * 0.9 + vec3(0.52, 0.49, 0.51);
}`);
/** Eight signs from empty to full, each a 5x5 dot pattern packed into one number. */
const ASCII = filter(`
uniform float p_rows;
float sign_(int n, vec2 p) {
  ivec2 i = ivec2(floor(p * vec2(6.0, 6.0)));
  if (i.x > 4 || i.y > 4) return 0.0;
  return float((n >> (i.y * 5 + i.x)) & 1);
}
vec3 filtered(vec3 c) {
  vec2 n = vec2(floor(p_rows * aspect * 1.25), p_rows);
  vec2 q = uv * n, cell = floor(q);
  vec3 a = vec3(0);
  for (int i = 0; i < 4; i++) a += texture(scene, (cell + vec2(0.25 + 0.5 * float(i & 1), 0.25 + 0.5 * float(i >> 1))) / n).rgb / 4.0;
  float v = clamp(luma(a) * 1.15, 0.0, 0.999);
  int k = int(v * 8.0);
  int dots = k == 0 ? 0 : k == 1 ? 4194304 : k == 2 ? 131200 : k == 3 ? 14336 : k == 4 ? 145536
           : k == 5 ? 18157905 : k == 6 ? 11512810 : 33080895;
  return a * 0.22 + (a / max(luma(a), 0.08)) * (0.35 + 0.75 * v) * sign_(dots, fract(q));
}`);
const POSTERIZE = filter(`
uniform float p_steps;
vec3 filtered(vec3 c) {
  c = mix(vec3(luma(c)), c, 1.35);
  return floor(clamp(c, 0.0, 0.999) * p_steps) / (p_steps - 1.0);
}`);

export const FILTERS: readonly EffectPlugin[] = [
  matrix,
  hologram,
  post('cartoon', 'Cartoon', ['cartoon', 'toon'], CARTOON, {
    steps: { type: 'range', label: 'Shades', min: 3, max: 9, step: 1, default: 5 },
  }),
  post('sketch', 'Sketch', ['sketch', 'pencil', 'pencil sketch'], SKETCH),
  post('posterize', 'Poster', ['posterize', 'poster'], POSTERIZE, {
    steps: { type: 'range', label: 'Colours', min: 2, max: 8, step: 1, default: 4 },
  }),
  post('thermal', 'Thermal', ['thermal', 'heat vision'], THERMAL),
  post('night', 'Night vision', ['night vision', 'night mode'], NIGHT),
  post('pixel', 'Pixel', ['pixel', 'pixels', 'pixelate', 'eight bit'], PIXEL, {
    blocks: { type: 'range', label: 'Blocks', min: 36, max: 180, step: 12, default: 96 },
  }),
  post('ascii', 'ASCII', ['ascii', 'ask key', 'askee', 'ask you', 'text mode'], ASCII, {
    rows: { type: 'range', label: 'Rows', min: 30, max: 90, step: 4, default: 50 },
  }),
  post('glitch', 'Glitch', ['glitch', 'rgb split'], GLITCH, {
    strength: { type: 'range', label: 'Strength', min: 0.3, max: 2, step: 0.1, default: 1 },
  }),
  post('vhs', 'VHS', ['vhs', 'v h s', 'video tape', 'tape'], VHS),
];
