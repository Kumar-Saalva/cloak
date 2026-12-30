import type { EffectPlugin } from '../types';
import { PRELUDE, rgb } from '../glsl';
import { countOf, degreeOf, KEYS, nameOf, SCALES, tuningOf } from './scales';
import { MOST_STRINGS, type AirString, type Draft } from './strings';

/** The strings, and the one that is being made. */
const LINES = MOST_STRINGS + 1;
const RINGS = 2;

const GLOW = `${PRELUDE}
uniform vec4 lines[${LINES}];   // both ends, x from the middle, in heights of the picture
uniform vec4 looks[${LINES}];   // colour, and 1 for a string or 2 for one that is being made
uniform vec4 waves[${LINES}];   // how far it swings: in one arc, in two; where it was plucked; flash
uniform vec4 rings[${RINGS}];   // middle, size, strength
uniform int count;
void main() {
  vec3 c = texture(scene, uv).rgb;
  vec2 at = square(uv) - vec2(aspect * 0.5, 0.0);
  float dot1 = 1.3 / size.y;
  for (int i = 0; i < count; i++) {
    vec2 a = lines[i].xy, ab = lines[i].zw - a, p = at - a;
    float l = max(length(ab), 1e-4);
    vec2 along = ab / l;
    float s = dot(p, along) / l, off = along.x * p.y - along.y * p.x;
    if (abs(off) > 0.09 || s * l < -0.09 || (s - 1.0) * l > 0.09) continue;
    float k = clamp(s, 0.0, 1.0), past = (s - k) * l;
    vec4 w = waves[i];
    off -= w.x * sin(3.14159 * k) + w.y * sin(6.28318 * k);
    float d = length(vec2(off, past));
    float ringing = min(1.0, (abs(w.x) + abs(w.y)) * 60.0);
    float near = exp(-pow((k - w.z) * l * 9.0, 2.0)) * w.w;
    float core = smoothstep(0.0022 + dot1 + near * 0.003, 0.0012, d);
    float glow = exp(-d * mix(95.0, 55.0, max(w.w, ringing * 0.5))) * (0.5 + 0.5 * w.w + near);
    float ends = smoothstep(0.0085 + dot1, 0.0085, min(length(p), length(at - lines[i].zw)));
    if (looks[i].w > 1.5) core *= step(0.45, fract(s * l * 28.0 - time * 1.5));
    vec3 tint = looks[i].rgb;
    // Darker right behind it, so that it shows in front of a white wall too.
    c *= 1.0 - amount * 0.45 * exp(-d * 120.0);
    c = mix(c, tint, amount * min(1.0, glow * 0.45)) + tint * glow * 0.6 * amount;
    c = mix(c, mix(tint, vec3(1), 0.7), amount * max(core, ends * 0.9));
  }
  for (int i = 0; i < ${RINGS}; i++) {
    if (rings[i].w <= 0.0) continue;
    float d = abs(length(at - rings[i].xy) - rings[i].z);
    c = mix(c, vec3(1), amount * rings[i].w * smoothstep(0.003 + dot1, 0.002, d));
  }
  o = vec4(c, 1.0);
}`;

/** One for each note of a scale, so that the same note in another octave has the same colour. */
const TINTS = ['#22d3ee', '#a78bfa', '#f472b6', '#fbbf24', '#4ade80'].map(rgb);
const FLASH_S = 0.35;
/** A string swings far too fast to see, so this is a slow version of it. */
const SWINGS = 7;

/** How far a string swings `age` seconds after its last pluck: in one arc and in two. */
export function swing(hit: AirString['hit'], length: number, age: number): [number, number] {
  if (!hit || age < 0 || age > 4) return [0, 0];
  const far = 0.022 * Math.min(1, length * 2) * (0.35 + 0.65 * hit.force) * Math.exp(-age * 1.7);
  const turn = 2 * Math.PI * SWINGS * age;
  return [
    far * Math.sin(Math.PI * hit.where) * Math.cos(turn),
    far * 0.5 * Math.sin(2 * Math.PI * hit.where) * Math.cos(turn * 2) * Math.exp(-age * 2),
  ];
}

export const AIR_STRINGS: EffectPlugin = {
  id: 'strings',
  name: 'Air Strings',
  category: 'gesture',
  models: ['hands'],
  bothHands: true,
  group: 'fingers',
  layer: 'foreground',
  params: {
    scale: {
      type: 'choice',
      label: 'Scale',
      options: Object.entries(SCALES).map(([id, { name }]) => [id, name] as const),
      default: 'hirajoshi',
    },
    key: { type: 'choice', label: 'Key', options: KEYS.map((k, i) => [String(i), k] as const), default: '0' },
    range: {
      type: 'choice',
      label: 'Notes',
      options: [
        ['normal', 'Normal'],
        ['high', 'High'],
        ['wide', 'Very low to high'],
      ],
      default: 'normal',
    },
    begin: {
      type: 'choice',
      label: 'Begin with',
      options: [
        ['nothing', 'No strings'],
        ['harp', 'A harp of eight'],
      ],
      default: 'nothing',
    },
    labels: {
      type: 'choice',
      label: 'Names of the notes',
      options: [
        ['none', 'None'],
        ['letters', 'C D E'],
        ['sargam', 'Sa Re Ga'],
      ],
      default: 'letters',
    },
    volume: { type: 'range', label: 'Volume', min: 0.1, max: 1, step: 0.05, default: 0.7 },
    hear: { type: 'toggle', label: 'I hear it too', default: true },
    signs: { type: 'toggle', label: 'Keep my hand signs working while I play', default: false },
  },
  voice: ['air strings', 'strings', 'air string', 'string'],
  shaders: [GLOW],
  create: () => ({
    render(f) {
      const { strings, draft, marks, fading } = f.strings;
      const tuning = tuningOf(f.params);
      const count = countOf(tuning);
      const now = performance.now() / 1000;
      const lines = new Float32Array(LINES * 4);
      const looks = new Float32Array(LINES * 4);
      const waves = new Float32Array(LINES * 4);
      const rings = new Float32Array(RINGS * 4);
      const all: (AirString | Draft)[] = draft ? [...strings, draft] : [...strings];
      all.forEach((s, i) => {
        const [a, b] = s.ends;
        lines.set([a.x, a.y, b.x, b.y], i * 4);
        const own = 'id' in s;
        const tint = own || s.ready ? (TINTS[degreeOf(s.note, tuning)] ?? [1, 1, 1]) : [0.6, 0.6, 0.6];
        // It turns red and trembles before a fist removes it.
        const gone = own ? (fading.get(s.id) ?? 0) : 0;
        const [r, g, b2] = tint.map((v, k) => v + ((k ? 0.1 : 1) - v) * gone) as [number, number, number];
        looks.set([r, g, b2, own ? 1 : 2], i * 4);
        if (gone) waves.set([0.006 * gone * Math.sin(now * 60), 0, 0.5, 0.4 * gone], i * 4);
        if (!own || !s.hit) return;
        // The model answers a moment after the frame was taken.
        const age = now - s.hit.at;
        const flash = (0.4 + 0.6 * s.hit.force) * Math.max(0, 1 - age / FLASH_S);
        waves.set([...swing(s.hit, Math.hypot(a.x - b.x, a.y - b.y), age), s.hit.where, flash], i * 4);
      });
      // It shows the user that a hand is seen, and closes with the pinch.
      marks.slice(0, RINGS).forEach(({ at, closed, sure }, i) => {
        rings.set([at.x, at.y, sure ? 0.02 : 0.05 - 0.022 * closed, sure ? 1 : 0.25 + 0.4 * closed], i * 4);
      });
      if (!all.length && !marks.length) return;
      f.draw(GLOW, {
        lines: { vec4s: lines },
        looks: { vec4s: looks },
        waves: { vec4s: waves },
        rings: { vec4s: rings },
        count: { int: all.length },
      });
      if (f.params.labels === 'none') return;
      const aspect = f.width / f.height;
      for (const s of all) {
        if (!('id' in s) && !s.ready) continue;
        const text = nameOf(Math.min(s.note, count - 1), tuning, f.params.labels === 'sargam');
        const p = f.picture({ kind: 'text', style: 'big', text });
        // Beyond the upper end, or inside the picture if there is no room.
        const [top, low] = s.ends[0].y < s.ends[1].y ? s.ends : [s.ends[1], s.ends[0]];
        const l = Math.max(1e-3, Math.hypot(low.x - top.x, low.y - top.y));
        const x = top.x - ((low.x - top.x) / l) * 0.04;
        const y = Math.max(0.03, top.y - ((low.y - top.y) / l) * 0.04);
        if (p) f.sprite(p, [x / aspect + 0.5, y], 0.05, 0, f.amount * 0.9);
      }
    },
  }),
};
