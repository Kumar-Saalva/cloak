import type { Params } from '../types';

/** Five notes each, so that no two of them sound wrong together. Semitones above the key note. */
export const SCALES = {
  hirajoshi: { name: 'Hirajoshi (Japanese)', steps: [0, 2, 3, 7, 8] },
  major: { name: 'Major pentatonic (Bhupali)', steps: [0, 2, 4, 7, 9] },
  minor: { name: 'Minor pentatonic (Dhani)', steps: [0, 3, 5, 7, 10] },
  malkauns: { name: 'Malkauns', steps: [0, 3, 5, 8, 10] },
  durga: { name: 'Durga', steps: [0, 2, 5, 7, 9] },
} as const;
export type ScaleName = keyof typeof SCALES;
export const isScale = (s: string): s is ScaleName => Object.hasOwn(SCALES, s);

export const KEYS = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'] as const;
const SARGAM = ['Sa', 're', 'Re', 'ga', 'Ga', 'ma', 'Ma', 'Pa', 'dha', 'Dha', 'ni', 'Ni'] as const;

/** The notes from long strings to short ones. */
export interface Tuning {
  scale: ScaleName;
  /** 0 = C ... 11 = B. */
  key: number;
  /** The octave of the lowest note: 3 starts at 131 Hz, which a laptop and Meet still carry. */
  octave: number;
  octaves: number;
}
export const countOf = (t: Tuning): number => t.octaves * SCALES[t.scale].steps.length;

/** As MIDI has it: 60 is the C in the middle of a piano. */
export function midiOf(index: number, t: Tuning): number {
  const { steps } = SCALES[t.scale];
  const n = steps.length;
  return 12 * (t.octave + 1 + Math.floor(index / n)) + t.key + (steps[((index % n) + n) % n] ?? 0);
}
export const frequencyOf = (midi: number): number => 440 * 2 ** ((midi - 69) / 12);
export const degreeOf = (index: number, t: Tuning): number => index % SCALES[t.scale].steps.length;

export function nameOf(index: number, t: Tuning, sargam: boolean): string {
  const midi = midiOf(index, t);
  if (sargam) return SARGAM[(((midi - t.key) % 12) + 12) % 12] ?? '';
  return `${KEYS[midi % 12] ?? ''}${Math.floor(midi / 12) - 1}`;
}

/** Strings of these lengths, in heights of the picture, have the highest and the lowest note. Arms reach further sideways. */
export const SHORTEST = 0.12;
const LONGEST = 1.5;
/** How far past the middle between two notes a string must get before its note changes, in notes. */
const CLING = 0.3;
/** The note for a length. `before` is the one that it has: it does not flicker between two. */
export function noteFor(length: number, count: number, before: number | null): number {
  // As on a real string, half the length is always the same step up.
  const r = Math.log(LONGEST / Math.max(1e-3, length)) / Math.log(LONGEST / SHORTEST);
  const at = Math.min(1, Math.max(0, r)) * (count - 1);
  return before !== null && before < count && Math.abs(at - before) < 0.5 + CLING ? before : Math.round(at);
}
/** The length for a note, for strings that are laid out ready to play. */
export const lengthFor = (index: number, count: number): number =>
  LONGEST * (SHORTEST / LONGEST) ** (index / Math.max(1, count - 1));

export const RANGES: Record<string, Pick<Tuning, 'octave' | 'octaves'>> & {
  normal: Pick<Tuning, 'octave' | 'octaves'>;
} = {
  normal: { octave: 3, octaves: 4 },
  high: { octave: 4, octaves: 3 },
  // The lowest are weak on small loudspeakers.
  wide: { octave: 2, octaves: 5 },
};

/** From the settings of the effect. */
export function tuningOf(p: Params): Tuning {
  const scale = String(p.scale);
  return {
    scale: isScale(scale) ? scale : 'hirajoshi',
    key: Number(p.key) || 0,
    ...(RANGES[String(p.range)] ?? RANGES.normal),
  };
}
