import { BOARD } from '../audio/sounds';
import { VOICES, type VoiceName } from '../audio/voices';
import { EFFECTS } from '../effects';
import { describe } from '../triggers/parser';
import type { GestureName, Intent, Scene, TransitionName } from '../shared/types';
import type { ExpressionName } from '../triggers/expressions';

export const SIGNS: Record<GestureName, string> = {
  Victory: '✌ Peace',
  Thumb_Up: '👍 Thumb up',
  Thumb_Down: '👎 Thumb down',
  Heart: '🫶 Heart hands',
  Pointing_Up: '☝ Pointing up',
  Open_Palm: '✋ Open palm',
  Closed_Fist: '✊ Fist, held',
  ILoveYou: '🤟 Love you',
};

export const FACES: Record<ExpressionName, string> = {
  blinks: '😑 Blink twice, quickly',
  mouth: '😮 Open mouth, held',
  brow: '🤨 Raised eyebrows',
  smile: '😁 Wide smile, held',
};
/** Effects that last as long as the sign or expression that started them. */
export const HELD: readonly string[] = ['charge', 'fire', 'sparkles'];

/** What a hand sign or an expression can be set to do. */
export function jobs(scenes: readonly Scene[]): [Intent | '', string][] {
  const named = (i: Intent): [Intent, string] => [i, describe(i)];
  return [
    ['', 'Nothing'],
    ['toggle', 'Vanish or return'],
    ['last', 'Last effect on or off'],
    ['snap', 'Turn to dust or back'],
    ['step', 'Step through the portal'],
    ['normal', 'Clear everything'],
    ['erase', 'Wipe the drawing or strings'],
    ['undo', 'Undo the last line or string'],
    ['memes:flip', 'Memes on or off'],
    // Signs that start something short, or last as long as they are held, use "on".
    ...EFFECTS.map((e) =>
      named(e.seconds || e.id === 'draw' || HELD.includes(e.id) ? `on:${e.id}` : `flip:${e.id}`),
    ),
    ...(Object.keys(VOICES) as VoiceName[]).map((v) => named(`voice:${v}`)),
    named('voice:none'),
    ...BOARD.map((s) => named(`sound:${s.id}`)),
    ...scenes.map((s) => named(`scene:${s.name}`)),
  ];
}

export const TRANSITIONS: readonly [TransitionName, string][] = [
  ['fade', 'Fade'],
  ['shimmer', 'Shimmer'],
  ['dust', 'Dust'],
  ['sparkle', 'Sparkles'],
  ['glitch', 'Glitch'],
  ['teleport', 'Teleport'],
  ['portal', 'Portal'],
];
