import { byId } from '../effects';
import type { Params } from '../effects/types';
import type { Settings } from '../shared/types';
import { DEFAULT_SETTINGS, RETIRED } from './settings';

const APP = 'cloak-settings';
/** Tied to this computer or browser: devices, files in the library, and where the pill is. */
const LOCAL = [
  'cameraId',
  'micId',
  'avatarId',
  'backdropId',
  'snapLineId',
  'snapTaught',
  'boardSounds',
  'remixPictures',
  'pillPos',
  'pillMinimized',
  'onboarded',
] as const satisfies readonly (keyof Settings)[];
const isLocal = (key: string): boolean => (LOCAL as readonly string[]).includes(key);

/** What may be in each setting that has only certain values. */
const CHOICES: Partial<Record<keyof Settings, readonly string[]>> = {
  cameraMode: ['virtual', 'transparent'],
  transition: ['fade', 'shimmer', 'dust', 'sparkle', 'glitch'],
  memeWho: ['me', 'call'],
  voiceLang: ['en-IN', 'en-US', 'hi-IN'],
  voicePrivacy: ['ptt', 'open'],
};
/** The same limits as the panel's sliders. */
const RANGES: Partial<Record<keyof Settings, readonly [min: number, max: number]>> = {
  fadeMs: [0, 2000],
  ghostStrength: [0.5, 0.7],
  dilatePx: [0, 24],
  featherPx: [0, 16],
  captureDelayS: [3, 10],
  clothTolerance: [0.03, 0.16],
  nudgeS: [1, 15],
  memeCooldownS: [0.5, 10],
  snapSensitivity: [0, 1],
  snapLineVolume: [0, 1],
  whooshVolume: [0, 1],
  boardVolume: [0, 1],
};
const MAX_BYTES = 2_000_000;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** What tells something about the user, or in which they may have written it. */
const PERSONAL = ['faceCalibration', 'memeTriggers', 'captionSelector', 'clothTable'] as const;
/** The effects' settings without anything that was typed, such as the name on the name tag. */
const untyped = (id: string, params: Params): Params =>
  Object.fromEntries(Object.entries(params).filter(([key]) => byId(id)?.params[key]?.type !== 'text'));

/**
 * Settings as a file for another computer. Memes with pictures are left to meme packs, which hold the files.
 * `share`: the file is for somebody else, so what is personal is left out.
 */
export function exportSettings(s: Settings, share = false): string {
  const settings = Object.fromEntries(
    Object.entries(s).filter(
      ([key, v]) =>
        !isLocal(key) && JSON.stringify(v) !== JSON.stringify(DEFAULT_SETTINGS[key as keyof Settings]),
    ),
  ) as Partial<Settings>;
  if (settings.memeTriggers)
    settings.memeTriggers = settings.memeTriggers.filter((t) => t.popup.type === 'emoji');
  if (share) {
    for (const key of PERSONAL) delete settings[key];
    if (settings.effectParams)
      settings.effectParams = Object.fromEntries(
        Object.entries(settings.effectParams).map(([id, p]) => [id, untyped(id, p)]),
      );
    if (settings.effectParams?.remix) delete settings.effectParams.remix.picture;
    settings.scenes = settings.scenes?.map((x) => ({
      ...x,
      effects: x.effects.map((e) => ({ id: e.id, params: untyped(e.id, e.params) })),
    }));
  }
  return JSON.stringify({ app: APP, version: 1, settings }, null, 2);
}

/** A file could be damaged or made by hand, so every value must look like the one that it replaces. */
function fits(key: keyof Settings, v: unknown): boolean {
  const known = DEFAULT_SETTINGS[key];
  if (key === 'faceCalibration')
    return (
      isObject(v) &&
      ['blink', 'jaw', 'brow', 'smile'].every((c) => {
        const pair = v[c];
        return Array.isArray(pair) && pair.length === 2 && pair.every((x) => typeof x === 'number');
      })
    );
  if (key === 'memeTriggers')
    return (
      Array.isArray(v) &&
      v.every(
        (t) =>
          isObject(t) &&
          typeof t.id === 'string' &&
          [t.phrases, t.aliases].every((l) => Array.isArray(l) && l.every((p) => typeof p === 'string')) &&
          isObject(t.popup) &&
          t.popup.type === 'emoji' &&
          typeof t.popup.text === 'string',
      )
    );
  if (key === 'scenes')
    return (
      Array.isArray(v) &&
      v.every(
        (s) =>
          isObject(s) &&
          typeof s.name === 'string' &&
          typeof s.mode === 'string' &&
          Array.isArray(s.effects) &&
          s.effects.every((e) => isObject(e) && typeof e.id === 'string' && isObject(e.params)),
      )
    );
  if (Array.isArray(known)) return Array.isArray(v) && v.every((x) => typeof x === 'string');
  if (isObject(known)) {
    if (!isObject(v)) return false;
    // Hand signs and expressions hold words, the other tables hold tables or words.
    const plain = Object.values(known).length > 0;
    return Object.values(v).every((x) => typeof x === 'string' || (!plain && isObject(x)));
  }
  if (typeof known === 'number') return typeof v === 'number' && Number.isFinite(v);
  return typeof v === typeof known && (!CHOICES[key] || CHOICES[key].includes(String(v)));
}

/** What to change for a file made by `exportSettings`. Throws, in words for the user, if it is none. */
export function importSettings(text: string): { patch: Partial<Settings>; skipped: string[] } {
  if (text.length > MAX_BYTES) throw new Error('That file is too big for Cloak settings.');
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    throw new Error('That file is not readable. Choose one that Cloak exported.');
  }
  if (!isObject(file) || file.app !== APP || !isObject(file.settings))
    throw new Error('That file is not from Cloak. Choose one that Cloak exported.');
  const patch: Record<string, unknown> = {};
  const skipped: string[] = [];
  for (const [key, v] of Object.entries(file.settings)) {
    if (RETIRED.includes(key)) continue;
    if (Object.hasOwn(DEFAULT_SETTINGS, key) && !isLocal(key) && fits(key as keyof Settings, v)) {
      const range = RANGES[key as keyof Settings];
      patch[key] = range ? Math.min(range[1], Math.max(range[0], v as number)) : v;
    } else skipped.push(key);
  }
  return { patch: patch, skipped };
}
