import type { Region } from '../gl/compositor';
import type { Mode, Settings, TransitionName } from '../shared/types';

/** What a mode hides and how the hidden part looks. */
export interface Look {
  region: Region;
  /** The extra model that finds the region, besides the person model. */
  finder: 'none' | 'classes' | 'hands' | 'cloth';
  /** False: runs on colour alone, with no model at all. */
  person: boolean;
  strength(s: Settings): number;
  tint: number;
  refraction: number;
}

const gone = { finder: 'none', person: true, strength: () => 1, tint: 0, refraction: 0 } as const;

export const LOOKS: Record<Exclude<Mode, 'none'>, Look> = {
  full: { ...gone, region: 'person' },
  ghost: { ...gone, region: 'person', strength: (s) => s.ghostStrength, tint: 1 },
  predator: { ...gone, region: 'person', refraction: 1 },
  teleport: { ...gone, region: 'person' },
  head: { ...gone, region: 'exceptHead', finder: 'classes' },
  headless: { ...gone, region: 'head', finder: 'classes' },
  clothes: { ...gone, region: 'clothes', finder: 'classes' },
  hands: { ...gone, region: 'shape', finder: 'hands' },
  chroma: { ...gone, region: 'shape', finder: 'cloth', person: false },
};

/** The fade length is the user's; the others have the length their choreography needs. */
export function transitionMs(name: TransitionName, s: Settings): number {
  return {
    fade: s.fadeMs,
    shimmer: 1200,
    dust: 2200,
    sparkle: 900,
    glitch: 700,
    teleport: 900,
    portal: 1400,
  }[name];
}
