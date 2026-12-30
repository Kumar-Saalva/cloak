import type { Mode } from '../shared/types';

/** Rounded down, so that 100 % means all of it. */
export const percent = (part: number): string => `${Math.floor(part * 100)} %`;
/** With this much of the room known, what is left is too little to notice. */
export const ENOUGH_KNOWN = 0.97;

/** Names shown to the user, in the order of the panel. */
export const MODES: Record<Exclude<Mode, 'none'>, { name: string; tells: string }> = {
  full: { name: 'Invisible', tells: 'Others see only your room.' },
  ghost: { name: 'Ghost', tells: 'Others can see through you.' },
  predator: { name: 'Predator', tells: 'Others see a shimmer where you are.' },
  head: { name: 'Floating head', tells: 'Others see only your head.' },
  headless: { name: 'Headless', tells: 'Others see you without a head.' },
  hands: { name: 'Invisible hands', tells: 'Your hands are gone.' },
  clothes: { name: 'Invisible clothes', tells: 'Others see the room through your clothes.' },
  chroma: { name: 'Magic cloth', tells: 'Whatever the cloth covers disappears.' },
  teleport: { name: 'Teleport', tells: 'Others see you somewhere else in the room.' },
};
