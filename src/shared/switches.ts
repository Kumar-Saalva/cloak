import type { Settings } from './types';

/** On/off settings that have a name to say. */
export type SwitchKey =
  | 'gestureEnabled'
  | 'expressionsEnabled'
  | 'nudgeEnabled'
  | 'snapEnabled'
  | 'snapLine'
  | 'whooshEnabled'
  | 'readableCards'
  | 'progressive'
  | 'paintWall'
  | 'lockExposure'
  | 'hudEnabled'
  | 'voiceEnabled';

export const SWITCHES: Record<SwitchKey & keyof Settings, { name: string; voice: readonly string[] }> = {
  gestureEnabled: { name: 'Hand signs', voice: ['hand signs', 'hand sign', 'gestures'] },
  expressionsEnabled: { name: 'Expressions', voice: ['expressions', 'expression', 'face triggers'] },
  nudgeEnabled: { name: 'Sleep reminder', voice: ['sleep reminder', 'sleep alert'] },
  snapEnabled: { name: 'Finger snap', voice: ['finger snap', 'finger snaps'] },
  snapLine: { name: 'Snap line', voice: ['snap line', 'mister stark', 'mr stark'] },
  whooshEnabled: { name: 'Sound effects', voice: ['sound effects', 'sound effect', 'sounds'] },
  readableCards: { name: 'Readable cards', voice: ['readable cards', 'card flip'] },
  progressive: { name: 'Room learning', voice: ['room learning', 'learning', 'learn room'] },
  paintWall: { name: 'AI wall', voice: ['ai wall', 'a i wall', 'painted wall'] },
  lockExposure: { name: 'Exposure lock', voice: ['exposure lock', 'lock exposure'] },
  hudEnabled: { name: 'Debug overlay', voice: ['debug overlay', 'debug'] },
  voiceEnabled: { name: 'Voice commands', voice: ['voice commands', 'voice command'] },
};
export const isSwitch = (key: string): key is SwitchKey => Object.hasOwn(SWITCHES, key);
