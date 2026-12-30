import { BOARD } from '../audio/sounds';
import { VOICES } from '../audio/voices';
import { AVATARS } from '../effects/avatar';
import { CATEGORIES, EFFECTS } from '../effects';
import { picturesOf } from '../effects/pixel-remix/choose';
import type { OwnPicture } from '../effects/pixel-remix/look';
import type { Category } from '../effects/types';
import type { Scene } from '../shared/types';
import { SWITCHES } from '../shared/switches';
import { MODE_PHRASES, normalize } from '../triggers/parser';
import { MODES } from './modes';

export interface Keyword {
  name: string;
  /** What to say to start it. Adding "return" ends it. */
  say: string;
  /** Said alone, "return" already ends being invisible. */
  end: string;
}
const entry = (name: string, say: string, end = `${say} return`): Keyword => ({ name, say, end });

/** Everything in the panel that can be switched by voice, and the words for it. */
export function keywords(
  scenes: readonly Scene[],
  sounds: readonly { name: string }[] = [],
  pictures: readonly OwnPicture[] = [],
): [group: string, list: Keyword[]][] {
  const modes = Object.entries(MODES).map(([mode, { name }]) =>
    mode === 'full'
      ? entry(name, 'vanish', 'return')
      : entry(name, MODE_PHRASES[mode as keyof typeof MODE_PHRASES]?.[0] ?? mode),
  );
  return [
    ['Modes', modes],
    ...(Object.entries(CATEGORIES) as [Category, string][]).map(([id, name]): [string, Keyword[]] => [
      name,
      EFFECTS.filter((e) => e.category === id).map((e) => entry(e.name, e.voice[0] ?? e.id)),
    ]),
    ['Avatars', AVATARS.map(([, name]) => entry(name, `avatar ${normalize(name).join(' ')}`))],
    [
      'Pictures for Pixel Remix',
      [
        ...picturesOf(pictures).map((p) => entry(p.name, `remix ${normalize(p.name).join(' ')}`)),
        entry('The next one', 'next picture'),
      ],
    ],
    ['Voice changer', Object.values(VOICES).map((v) => entry(`${v.name} voice`, v.voice[0] ?? v.name))],
    [
      'Soundboard',
      [...BOARD, ...sounds].map((s) =>
        entry(`${s.name} sound`, `sound ${normalize(s.name).join(' ')}`, 'stop sound'),
      ),
    ],
    ['Scenes', scenes.map((s) => entry(s.name, `scene ${s.name}`))],
    [
      'Switches',
      [
        entry('Meme Mode', 'memes'),
        entry('Room capture', 'capture room'),
        ...Object.values(SWITCHES).map((s) => entry(s.name, s.voice[0] ?? s.name)),
      ],
    ],
    [
      'While you draw or play',
      [
        entry('Last line or string back', 'undo', ''),
        entry('Clear the drawing', 'clear drawing', 'undo'),
        entry('Clear the strings', 'clear strings', 'undo'),
      ],
    ],
    ['Everything', [entry('All effects and modes', '', 'normal')]],
  ];
}
/** The words for one effect or mode button. */
export const tip = (say: string): string =>
  `Say “Hey Cloak, ${say}”, and “Hey Cloak, ${say} return” to end it`;
