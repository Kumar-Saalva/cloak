import type { TransitionName } from '../shared/types';

/** Sounds that are only on the soundboard. */
type Extra =
  | 'snap'
  | 'thunder'
  | 'chime'
  | 'explosion'
  | 'drumroll'
  | 'applause'
  | 'airhorn'
  | 'tada'
  | 'boing'
  | 'buzzer'
  | 'laser'
  | 'crickets';
export type SoundName = TransitionName | 'pop' | Extra;

/** The soundboard, in the order of its buttons. */
export const BOARD: readonly { id: SoundName; name: string }[] = [
  { id: 'fade', name: 'Whoosh' },
  { id: 'sparkle', name: 'Sparkle' },
  { id: 'chime', name: 'Magic chime' },
  { id: 'snap', name: 'Snap' },
  { id: 'thunder', name: 'Thunder' },
  { id: 'explosion', name: 'Explosion' },
  { id: 'drumroll', name: 'Drum roll' },
  { id: 'tada', name: 'Ta-da' },
  { id: 'applause', name: 'Applause' },
  { id: 'airhorn', name: 'Air horn' },
  { id: 'buzzer', name: 'Wrong answer' },
  { id: 'boing', name: 'Boing' },
  { id: 'laser', name: 'Laser' },
  { id: 'crickets', name: 'Crickets' },
  { id: 'pop', name: 'Pop' },
];
export const isSound = (id: string): id is SoundName => Object.hasOwn(RECIPES, id);

/** Sounds are synthesised rather than sampled, so there are no files to license. */
type Synth = (t: number, i: number) => number;
interface Tools {
  rate: number;
  random: () => number;
}

/** Noise through a state-variable band-pass whose centre moves; `f` maps time 0..1 to Hz. */
function sweptNoise({ rate, random }: Tools, f: (t: number) => number, damping = 0.5): Synth {
  let low = 0;
  let band = 0;
  return (t) => {
    const k = 2 * Math.sin((Math.PI * f(t)) / rate);
    const high = random() * 2 - 1 - low - damping * band;
    band += k * high;
    low += k * band;
    return band;
  };
}

/** Bells: each has a start time, pitch and quick decay. */
function bells(
  { rate, random }: Tools,
  seconds: number,
  count: number,
  from: number,
  to: number,
  fall = 14,
): Synth {
  const notes = Array.from({ length: count }, (_, n) => ({
    at: (n / count) * 0.7 * seconds,
    hz: from * (to / from) ** ((n + random() * 0.6) / count),
  }));
  return (_, i) => {
    let v = 0;
    for (const { at, hz } of notes) {
      const s = i / rate - at;
      if (s > 0)
        v += Math.exp(-s * fall) * (Math.sin(2 * Math.PI * hz * s) + 0.4 * Math.sin(5.4 * Math.PI * hz * s));
    }
    return v;
  };
}

/** A brass-like tone: many overtones, a little out of tune with each other. */
const brass = (hz: number, s: number): number => {
  let v = 0;
  for (const d of [0.994, 1, 1.007]) {
    const p = (hz * d * s) % 1;
    v += 2 * p - 1;
  }
  return v / 3;
};
const after = (s: number, start: number): number => Math.max(0, s - start);

const RECIPES: Record<SoundName, { seconds: number; make: (tools: Tools, seconds: number) => Synth }> = {
  fade: {
    seconds: 0.7,
    make: (o) => {
      const air = sweptNoise(o, (t) => 300 + 2400 * t * t);
      return (t, i) => air(t, i) * Math.sin(Math.PI * t) ** 1.5;
    },
  },
  shimmer: {
    seconds: 1.2,
    make: (o, s) => {
      const air = sweptNoise(o, (t) => 500 + 900 * t, 0.15);
      const ring = bells(o, s, 7, 700, 1500);
      return (t, i) =>
        (air(t, i) * (0.6 + 0.4 * Math.sin(60 * t)) + ring(t, i) * 0.5) * Math.sin(Math.PI * t);
    },
  },
  dust: {
    seconds: 2,
    make: (o) => {
      const wind = sweptNoise(o, (t) => 900 - 500 * t);
      const grit = sweptNoise(o, () => 3200, 0.8);
      let grain = 0;
      return (t, i) => {
        // Random grains, densest while most of the body is falling apart.
        if (o.random() < (140 * Math.sin(Math.PI * t)) / o.rate) grain = 1;
        grain *= 1 - 220 / o.rate;
        return wind(t, i) * Math.sin(Math.PI * t) ** 2 * 0.7 + grit(t, i) * grain * 2.5;
      };
    },
  },
  sparkle: { seconds: 1, make: (o, s) => bells(o, s, 12, 1200, 4200) },
  glitch: {
    seconds: 0.6,
    make: (o) => {
      let held = 0;
      let level = 0;
      let hz = 200;
      return (t, i) => {
        // New random pitch and loudness 28 times a second, played through a crude sample-and-hold.
        if (i % Math.round(o.rate / 28) === 0) {
          hz = 90 + o.random() * 900;
          level = o.random() > 0.35 ? 1 : 0;
        }
        if (i % 9 === 0)
          held = Math.sign(Math.sin((2 * Math.PI * hz * i) / o.rate)) + (o.random() - 0.5) * 0.6;
        return held * level * (1 - t);
      };
    },
  },
  portal: {
    seconds: 1.4,
    make: (o) => {
      const wind = sweptNoise(o, (t) => 250 + 1500 * t * t, 0.25);
      let phase = 0;
      return (t, i) => {
        phase += (2 * Math.PI * (70 + 260 * t * t)) / o.rate;
        const whirl = 0.6 + 0.4 * Math.sin(2 * Math.PI * (3 * t + 6 * t * t));
        return (wind(t, i) + Math.sin(phase) * 0.5) * whirl * Math.sin(Math.PI * t) ** 0.8;
      };
    },
  },
  pop: {
    seconds: 0.13,
    make: (o) => {
      let phase = 0;
      return (t) => {
        phase += (2 * Math.PI * (320 + 900 * t)) / o.rate;
        return Math.sin(phase) * Math.exp(-t * 5);
      };
    },
  },
  snap: {
    seconds: 0.25,
    make: (o) => {
      const click = sweptNoise(o, () => 2300, 0.35);
      const body = sweptNoise(o, () => 1100, 0.3);
      return (t, i) => {
        const s = i / o.rate;
        return click(t, i) * Math.exp(-s * 90) + body(t, i) * 0.35 * Math.exp(-s * 45);
      };
    },
  },
  thunder: {
    seconds: 4,
    make: (o) => {
      const crack = sweptNoise(o, (t) => 1800 - 1500 * Math.min(1, t * 6), 0.9);
      const rumble = sweptNoise(o, (t) => 110 - 50 * t, 0.7);
      const claps = Array.from({ length: 7 }, (_, n) => ({
        at: n * 0.32 * (0.6 + o.random()),
        k: 1 - n * 0.11,
      }));
      return (t, i) => {
        const s = i / o.rate;
        const roll = claps.reduce((v, c) => (s > c.at ? v + c.k * Math.exp(-(s - c.at) * 3.2) : v), 0);
        return crack(t, i) * Math.exp(-s * 7) * 0.8 + rumble(t, i) * roll * 1.6 * (1 - t);
      };
    },
  },
  chime: { seconds: 2.4, make: (o, s) => bells(o, s, 9, 520, 3100, 4) },
  explosion: {
    seconds: 2.6,
    make: (o) => {
      const blast = sweptNoise(o, (t) => 1400 * Math.exp(-t * 7) + 70, 0.9);
      let phase = 0;
      return (t, i) => {
        const s = i / o.rate;
        phase += (2 * Math.PI * (34 + 70 * Math.exp(-s * 9))) / o.rate;
        const hit = Math.tanh(blast(t, i) * 2.4) * Math.exp(-s * 2.4);
        return hit + Math.sin(phase) * Math.exp(-s * 3.5) * 0.9;
      };
    },
  },
  drumroll: {
    seconds: 3,
    make: (o) => {
      const skin = sweptNoise(o, () => 1700, 0.9);
      const [last, gap] = [2.45, 1 / 26];
      return (t, i) => {
        const s = i / o.rate;
        const hit = (from: number): number =>
          (skin(t, i) + 0.8 * Math.sin(2 * Math.PI * 185 * from)) * Math.exp(-from * 28);
        // Grows louder, then one last beat.
        return s < last ? hit(s % gap) * (0.25 + 0.5 * (s / last) ** 2) : hit(s - last) * 1.5;
      };
    },
  },
  applause: {
    seconds: 3.5,
    make: (o) => {
      const [bright, dull] = [sweptNoise(o, () => 1900, 0.6), sweptNoise(o, () => 950, 0.6)];
      let [a, b] = [0, 0];
      return (t, i) => {
        const crowd = Math.min(1, t * 7) * Math.min(1, (1 - t) * 2.2);
        if (o.random() < (130 * crowd) / o.rate) a += 0.5 + o.random();
        if (o.random() < (90 * crowd) / o.rate) b += 0.5 + o.random();
        a *= 1 - 190 / o.rate;
        b *= 1 - 150 / o.rate;
        return bright(t, i) * a + dull(t, i) * b;
      };
    },
  },
  airhorn: {
    seconds: 1.6,
    make: (o) => (_, i) => {
      const s = i / o.rate;
      // Two short blasts and a long one.
      const [from, to] = s < 0.2 ? [0, 0.15] : s < 0.4 ? [0.2, 0.35] : [0.4, 1.5];
      const loud = Math.min(1, (s - from) * 90) * Math.min(1, Math.max(0, to - s) * 25);
      const bend = 1 - 0.05 * Math.exp(-(s - from) * 30);
      return Math.tanh((brass(466 * bend, s) + brass(587 * bend, s) + brass(698 * bend, s)) * 1.6) * loud;
    },
  },
  tada: {
    seconds: 1.9,
    make: (o) => (_, i) => {
      const s = i / o.rate;
      const chord = (hz: number[], from: number, fall: number): number =>
        s < from
          ? 0
          : hz.reduce((v, h) => v + brass(h, s), 0) *
            Math.min(1, (s - from) * 60) *
            Math.exp(-(s - from) * fall);
      return s < 0.17 ? chord([392, 494, 587], 0, 9) : chord([523, 659, 784, 1047], 0.17, 2.2);
    },
  },
  boing: {
    seconds: 0.9,
    make: (o) => {
      let phase = 0;
      return (t, i) => {
        const s = i / o.rate;
        phase += (2 * Math.PI * (170 + 150 * t + 70 * Math.sin(2 * Math.PI * (13 - 5 * t) * s))) / o.rate;
        return (Math.sin(phase) + 0.4 * Math.sin(2 * phase) + 0.2 * Math.sin(3 * phase)) * Math.exp(-s * 4);
      };
    },
  },
  buzzer: {
    seconds: 0.9,
    make: (o) => (t, i) => {
      const s = i / o.rate;
      return (
        Math.tanh((brass(116, s) + brass(123, s)) * 2.5) * Math.min(1, s * 80) * Math.min(1, (1 - t) * 12)
      );
    },
  },
  laser: {
    seconds: 0.45,
    make: (o) => {
      let phase = 0;
      return (t) => {
        phase += (2 * Math.PI * (180 + 2600 * Math.exp(-t * 6))) / o.rate;
        return (Math.sin(phase) + 0.35 * Math.sign(Math.sin(phase))) * (1 - t) ** 1.3;
      };
    },
  },
  crickets: {
    seconds: 3.2,
    make: (o) => (_, i) => {
      const s = i / o.rate;
      // Each cricket: three quick pulses, then a rest.
      const cricket = (hz: number, every: number, shift: number): number => {
        const at = after(s, shift) % every;
        if (s < shift || at > 0.13) return 0;
        return Math.sin(2 * Math.PI * hz * s) * Math.sin(Math.PI * ((at * 23) % 1)) ** 2;
      };
      return cricket(4300, 0.62, 0.05) + 0.6 * cricket(3900, 0.81, 0.3) + 0.35 * cricket(4700, 0.7, 0.5);
    },
  },
  teleport: {
    seconds: 0.9,
    make: (o) => {
      let phase = 0;
      const air = sweptNoise(o, (t) => 3000 - 2400 * t);
      return (t, i) => {
        // Two zaps, one per flash.
        const s = t < 0.5 ? t * 2 : t * 2 - 1;
        phase += (2 * Math.PI * (t < 0.5 ? 1800 * 0.08 ** s : 150 * 12 ** s)) / o.rate;
        return (Math.sin(phase) + air(t, i) * 0.5) * Math.sin(Math.PI * s) ** 0.6;
      };
    },
  },
};

/** A return plays the vanish sound backwards, like its picture. */
export function renderSound(
  name: SoundName,
  rate: number,
  vanishing: boolean,
  random: () => number = Math.random,
): Float32Array<ArrayBuffer> {
  const { seconds, make } = RECIPES[name];
  const n = Math.floor(rate * seconds);
  const next = make({ rate, random }, seconds);
  const out = new Float32Array(n);
  let peak = 1e-6;
  for (let i = 0; i < n; i++) {
    out[i] = next(i / n, i);
    peak = Math.max(peak, Math.abs(out[i] ?? 0));
  }
  // Short ramps at both ends avoid clicks.
  const ramp = rate * 0.01;
  for (let i = 0; i < n; i++)
    out[i] = ((out[i] ?? 0) / peak) * 0.8 * Math.min(1, i / ramp, (n - 1 - i) / ramp);
  return vanishing ? out : out.reverse();
}
