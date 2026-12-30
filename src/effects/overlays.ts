import { PRELUDE, rgb } from './glsl';
import type { EffectPlugin, Picture } from './types';

const overlay = { category: 'overlay', models: [], shaders: [] } as const;

/** Emoji that rise from the bottom, in several sizes. Also used by Meme Mode's own popups. */
const COPIES = 14;
const rnd = (i: number, k: number): number => {
  const x = Math.sin(i * 127.1 + k * 311.7) * 43758.5453;
  return x - Math.floor(x);
};
const emoji: EffectPlugin = {
  ...overlay,
  id: 'emoji',
  name: 'Emoji burst',
  layer: 'foreground',
  seconds: 4.5,
  params: { text: { type: 'text', label: 'Emoji', maxLength: 24, default: '🎉' } },
  voice: ['emoji', 'emojis', 'emoji burst', 'reaction'],
  create: () => ({
    render(f) {
      const all = [...new Intl.Segmenter().segment(String(f.params.text))]
        .map((s) => s.segment)
        .filter((s) => s.trim());
      for (let i = 0; i < COPIES && all.length; i++) {
        const p = f.picture({ kind: 'emoji', text: all[i % all.length] ?? '' });
        const age = (f.t - rnd(i, 1) * 1.6) / 2.7;
        if (!p || age < 0 || age > 1) continue;
        const x = (i + 0.5) / COPIES + 0.03 * Math.sin(age * 7 + i);
        const y = 1.12 - (0.85 + 0.35 * rnd(i, 3)) * (1 - (1 - age) ** 1.6);
        const alpha = Math.min(1, (1 - age) * 4) * f.amount;
        f.sprite(p, [x, y], 0.09 + 0.09 * rnd(i, 2), 0.3 * Math.sin(age * 6 + i * 2), alpha);
      }
    },
  }),
};

const tag: EffectPlugin = {
  ...overlay,
  id: 'nametag',
  name: 'Name tag',
  layer: 'post',
  params: {
    name: { type: 'text', label: 'Name', maxLength: 40, default: '' },
    title: { type: 'text', label: 'Second line', maxLength: 60, default: '' },
    colour: { type: 'colour', label: 'Colour', default: '#a78bfa' },
  },
  voice: ['name tag', 'nametag', 'lower third'],
  create: () => ({
    render(f) {
      const name = String(f.params.name).trim();
      if (!name) return;
      const p = f.picture({
        kind: 'text',
        style: 'tag',
        text: name,
        small: String(f.params.title).trim(),
        colour: String(f.params.colour),
      });
      if (!p) return;
      const height = 0.15;
      const wide = (height * p.width * f.height) / (p.height * f.width);
      // Slides in from the left. Long names shrink to fit.
      const fit = Math.min(1, 0.9 / wide);
      f.sprite(p, [0.04 + (wide * fit) / 2 - (1 - f.amount) ** 2 * (wide + 0.1), 0.86], height * fit);
    },
  }),
};

const timer: EffectPlugin = {
  ...overlay,
  id: 'timer',
  name: 'Countdown',
  layer: 'post',
  params: { minutes: { type: 'range', label: 'Minutes', min: 0.5, max: 30, step: 0.5, default: 5 } },
  voice: ['timer', 'countdown', 'start timer'],
  create() {
    let last: Picture | null = null;
    return {
      render(f) {
        // By the clock, so that it goes on while the camera restarts.
        const passed = Number(f.params.passed ?? f.t);
        const left = Math.max(0, Math.ceil(Number(f.params.minutes) * 60 - passed));
        const text = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
        // The next number is made while the last one still shows.
        last =
          f.picture({ kind: 'text', style: 'big', text, colour: left <= 10 ? '#ff5d5d' : '#ffffff' }) ?? last;
        const pulse = left <= 10 && left > 0 ? 1 + 0.12 * (1 - (f.t % 1)) : 1;
        if (last && (left > 0 || f.t % 1 < 0.6)) f.sprite(last, [0.87, 0.12], 0.13 * pulse, 0, f.amount);
      },
    };
  },
};

/**
 * Covers the whole picture, so it can never be taken for the person. The word "Away" is part of the
 * card and cannot be changed or removed.
 */
const CARD = `${PRELUDE}
uniform vec3 tint;
void main() {
  vec2 p = square(uv - 0.5);
  vec3 c = mix(vec3(0.05, 0.05, 0.09), tint * 0.35, uv.y);
  for (int i = 0; i < 4; i++) {
    float k = float(i);
    float y = 0.18 + k * 0.09 + 0.04 * sin(p.x * (2.5 + k) + time * (0.5 + 0.12 * k) + k * 2.0);
    c = mix(c, tint * (0.30 + 0.13 * k), smoothstep(0.0, 0.004, p.y - y) * 0.6);
  }
  for (int i = 0; i < 12; i++) {
    float k = float(i);
    vec2 at = vec2((hash(vec2(k, 1.0)) - 0.5) * aspect, 0.6 - fract(hash(vec2(k, 2.0)) + time * 0.03 * (1.0 + hash(vec2(k, 3.0)))) * 1.2);
    c += tint * 0.16 * smoothstep(0.06 * hash(vec2(k, 4.0)) + 0.01, 0.0, length(p - at));
  }
  o = vec4(mix(texture(scene, uv).rgb, c, smoothstep(0.0, 1.0, amount)), 1.0);
}`;
const away: EffectPlugin = {
  ...overlay,
  id: 'brb',
  name: 'Be right back',
  layer: 'post',
  params: {
    text: { type: 'text', label: 'Text', maxLength: 40, default: 'Be right back' },
    colour: { type: 'colour', label: 'Colour', default: '#7c5cff' },
  },
  voice: ['be right back', 'right back', 'brb', 'away'],
  shaders: [CARD],
  create: () => ({
    render(f) {
      f.draw(CARD, { tint: rgb(f.params.colour) });
      const line = f.picture({ kind: 'text', style: 'big', text: String(f.params.text) || 'Be right back' });
      const label = f.picture({ kind: 'text', style: 'tag', text: 'Away', colour: String(f.params.colour) });
      const fit = (p: Picture, height: number): number =>
        Math.min(height, (0.88 * p.height * f.width) / (p.width * f.height));
      if (label) f.sprite(label, [0.5, 0.33], 0.12, 0, f.amount);
      if (line) f.sprite(line, [0.5, 0.52 + 0.008 * Math.sin(f.t * 1.6)], fit(line, 0.2), 0, f.amount);
    },
  }),
};

export const OVERLAYS: readonly EffectPlugin[] = [emoji, tag, timer, away];
