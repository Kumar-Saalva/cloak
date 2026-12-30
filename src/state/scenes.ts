import type { Scene, Settings } from '../shared/types';

const scene = (
  name: string,
  about: string,
  effects: (string | [id: string, params: Scene['effects'][number]['params']])[],
  mode: Scene['mode'] = 'none',
): Scene => ({
  name,
  about,
  mode,
  effects: effects.map((e) => (typeof e === 'string' ? { id: e, params: {} } : { id: e[0], params: e[1] })),
});

/** Scenes that come with Cloak. They are not part of the settings, so deleting one only hides it. */
export const BUILT_IN: readonly Scene[] = [
  scene('beach', 'Sunset by the sea', ['beach']),
  scene('ocean', 'Deep under water', ['ocean']),
  scene('cozy', 'By the fireplace, with snow falling', [
    'fireplace',
    ['snow', { where: 'front', strength: 0.3 }],
  ]),
  scene('city', 'Skyline on a rainy night', ['city', ['rain', { where: 'both', strength: 0.4 }]]),
  scene('retro', 'Eighties neon sunset on an old tape', ['synthwave', 'vhs']),
  scene('winter', 'Northern lights and snow', ['aurora', 'snow']),
  scene('space', 'A hologram among the stars', ['stars', 'hologram']),
  scene('storm', 'Rain and lightning', ['rain', 'lightning']),
  scene('haunted', 'A ghost in the fog', ['fog', 'lightning'], 'ghost'),
  scene('wizard', 'A shimmer with a purple aura', [['aura', { colour: '#8b5cf6' }]], 'predator'),
  scene('hero', 'Golden aura; hold your hands together for an energy ball', [
    ['aura', { colour: '#fbbf24' }],
    ['energy', { colour: '#fbbf24' }],
  ]),
  scene('hacker', 'Made of green code, with glitches', ['matrix', 'glitch']),
  scene('multiverse', 'Copies of you around a portal', ['portal', 'clones']),
  scene('comic', 'Drawn like a comic', [['waves', { colour: '#ff8a1f' }], 'cartoon']),
  scene('party', 'Neon waves, confetti and emoji', [['waves', { colour: '#ff4fa3' }], 'confetti', 'emoji']),
];

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The user's own scenes, then those of Cloak that are neither hidden nor replaced. */
export function allScenes(s: Pick<Settings, 'scenes' | 'hiddenScenes'>): Scene[] {
  return [
    ...s.scenes,
    ...BUILT_IN.filter(
      (b) => !s.scenes.some((x) => same(x.name, b.name)) && !s.hiddenScenes.includes(b.name),
    ),
  ];
}

/** The settings without this scene. */
export function withoutScene(
  s: Pick<Settings, 'scenes' | 'hiddenScenes'>,
  name: string,
): Pick<Settings, 'scenes' | 'hiddenScenes'> {
  const builtIn = BUILT_IN.some((b) => same(b.name, name)) && !s.hiddenScenes.includes(name);
  return {
    scenes: s.scenes.filter((x) => !same(x.name, name)),
    hiddenScenes: builtIn ? [...s.hiddenScenes, name] : [...s.hiddenScenes],
  };
}
