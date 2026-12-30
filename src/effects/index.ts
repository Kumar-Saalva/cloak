import { BACKGROUND } from './background';
import { BODY } from './body';
import { AIR_STRINGS } from './air-strings';
import { AVATAR } from './avatar';
import { FACE } from './face';
import { FILTERS } from './filters';
import { GESTURES } from './gestures';
import { OVERLAYS } from './overlays';
import { REMIX, REMIX_HEAD } from './pixel-remix';
import { CAPTIONS } from './subtitles';
import type { Category, EffectPlugin, Layer, Params, Registered } from './types';

const all = [
  ...FACE,
  AVATAR,
  ...BACKGROUND,
  ...BODY,
  ...FILTERS,
  ...GESTURES,
  AIR_STRINGS,
  ...OVERLAYS,
  CAPTIONS,
  REMIX,
  REMIX_HEAD,
];

/**
 * Within the person layer, effects that change the cut-out come before those that draw something
 * around it. Everywhere else the order of the lists above counts.
 */
const PERSON_ORDER = [
  'avatar',
  'bighead',
  'giant',
  'tiny',
  'xray',
  'matrix',
  'hologram',
  'aura',
  'clones',
  'echo',
];

/** Every effect, in drawing order. To add one, put it in one of the lists above. */
export const EFFECTS: readonly Registered[] = [...all]
  .sort((a: EffectPlugin, b: EffectPlugin) => PERSON_ORDER.indexOf(a.id) - PERSON_ORDER.indexOf(b.id))
  .map((p, order) => ({ ...p, order }));

const table = new Map(EFFECTS.map((p) => [p.id, p]));
export const byId = (id: string): Registered | undefined => table.get(id);

export const layersOf = (p: EffectPlugin, params: Params): readonly Layer[] =>
  typeof p.layer === 'function' ? p.layer(params) : [p.layer];

/** Settings hold only what the user changed. Values that no longer fit the effect are ignored. */
export function withDefaults(p: EffectPlugin, params: Params): Params {
  const out: Params = { ...params };
  for (const [key, d] of Object.entries(p.params)) {
    const v = out[key];
    if (typeof v !== typeof d.default || Number.isNaN(v)) out[key] = d.default;
    // Files made by hand may hold anything.
    else if (d.type === 'range') out[key] = Math.min(d.max, Math.max(d.min, Number(v)));
  }
  return out;
}

export const CATEGORIES: Record<Category, string> = {
  face: 'Face and avatar',
  background: 'Background and weather',
  body: 'Body',
  filter: 'Filters',
  gesture: 'Celebrate and gestures',
  overlay: 'On-screen cards',
};
