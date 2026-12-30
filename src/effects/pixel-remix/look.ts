import type { Params, ParamSchema } from '../types';

/** Bundled pictures: file name, and what to call them. */
export const BUNDLED: readonly (readonly [id: string, name: string])[] = [
  ['obama', 'Obama'],
  ['cat', 'Cat'],
  ['skull', 'Skull'],
  ['smiley', 'Smiley'],
  ['pumpkin', 'Pumpkin'],
];
/** Until the user chooses another. */
export const PICTURE = 'obama';
/** The user's own pictures: ids in the library. */
export interface OwnPicture {
  id: string;
  name: string;
}
export const MOST_PICTURES = 40;
export const MOST_LETTERS = 24;

/** In the panel. The picture itself is chosen in its gallery there, and is in the same settings as `picture`. */
export const LOOK: ParamSchema = {
  strong: { type: 'range', label: 'Subtle ↔ Strong', min: 0, max: 1, step: 0.05, default: 0.5 },
  cells: {
    type: 'choice',
    label: 'Squares',
    options: [
      ['64', 'Large'],
      ['96', 'Normal'],
      ['128', 'Small'],
    ],
    default: '96',
  },
  style: {
    type: 'choice',
    label: 'Style',
    options: [
      ['solid', 'Solid squares'],
      ['dots', 'Round dots'],
      ['raw', 'Raw pixels'],
    ],
    default: 'solid',
  },
  levels: {
    type: 'choice',
    label: 'Help for dark clothes',
    options: [
      ['off', 'Off'],
      ['auto', 'Auto'],
      ['strong', 'Strong'],
    ],
    default: 'auto',
  },
  eyes: { type: 'toggle', label: 'Clearer eyes and mouth', default: false },
  tint: {
    type: 'range',
    label: 'Tint in % (no longer a pure rearrangement)',
    min: 0,
    max: 25,
    step: 5,
    default: 0,
  },
};

export type Levels = 'off' | 'auto' | 'strong';
export interface Look {
  cells: number;
  /** How much a cell resists being moved far. */
  nearness: number;
  /** For the shader: 0 = solid, 1 = dots, 2 = raw. */
  style: number;
  levels: Levels;
  eyes: boolean;
  /** 0..0.25 */
  tint: number;
}
const oneOf = <T extends string>(v: unknown, all: readonly T[], or: T): T => all.find((a) => a === v) ?? or;

export const lookOf = (p: Params): Look => ({
  cells: Number(oneOf(p.cells, ['64', '96', '128'], '96')),
  // In the middle as in obamify, and ten times as much or as little at the ends.
  nearness: 0.3 * 10 ** (1 - 2 * Number(p.strong ?? 0.5)),
  style: ['solid', 'dots', 'raw'].indexOf(oneOf(p.style, ['solid', 'dots', 'raw'], 'solid')),
  levels: oneOf(p.levels, ['off', 'auto', 'strong'], 'auto'),
  eyes: p.eyes === true,
  tint: Math.min(25, Math.max(0, Number(p.tint ?? 0) || 0)) / 100,
});
