import { readArms } from '../pipeline/arms';
import { onHead, UPRIGHT, type Pose } from './face-pose';
import { PRELUDE } from './glsl';
import type { EffectPlugin } from './types';

const PUPPET = `${PRELUDE}
uniform sampler2D puppet;
uniform float shown;
void main() {
  vec4 p = texture(person, uv), a = texture(puppet, vec2(uv.x, 1.0 - uv.y));
  // The avatar takes the person's place in every way: what follows treats it as them.
  vec4 now = vec4(a.a > 0.0 ? a.rgb / a.a : p.rgb, a.a * shown);
  o = vec4(mix(p.rgb, now.rgb, now.a > 0.0 ? amount : 0.0), mix(p.a, now.a, amount));
}`;

/** Nobody has been seen for this long: the avatar says so, rather than sit there as if somebody were. */
const AWAY_S = 4;
/** A picture older than this means that the avatar is stuck. */
const STUCK_S = 2.5;

/** Bundled ones by file name, with what the panel calls them. */
export const AVATARS = [
  ['dog', 'Dog'],
  ['cat', 'Cat'],
  ['tiger', 'Tiger'],
  ['shark', 'Shark'],
  ['penguin', 'Penguin'],
  ['frog', 'Frog'],
  ['bunny', 'Bunny'],
  ['dinosaur', 'Dinosaur'],
  ['yeti', 'Yeti'],
  ['robot', 'Robot'],
  ['alien', 'Alien'],
  ['astronaut', 'Astronaut'],
  ['skeleton', 'Skeleton'],
  ['vampire', 'Vampire'],
  ['witch', 'Witch'],
  ['snowman', 'Snowman'],
  ['pumpkin', 'Pumpkin'],
  ['banana', 'Banana'],
  ['girl', 'Red-haired girl'],
  ['hoodie', 'Hoodie'],
] as const;
/** The user's own file. */
export const OWN = 'own';

export const AVATAR: EffectPlugin = {
  id: 'avatar',
  name: 'Avatar',
  category: 'face',
  models: ['segmenter', 'face'],
  layer: (): readonly ['person', 'post'] => ['person', 'post'],
  room: true,
  voice: ['avatar', 'my avatar'],
  alsoNeeds: (p) => (p.arms ? ['hands'] : []),
  params: {
    who: { type: 'choice', label: 'Avatar', options: [...AVATARS, [OWN, 'My own file']], default: 'dog' },
    size: { type: 'range', label: 'Size', min: 0.6, max: 1.6, step: 0.05, default: 1 },
    arms: { type: 'toggle', label: 'Move its arms with mine', default: true },
    lips: { type: 'toggle', label: 'Move its mouth with my voice', default: true },
  },
  shaders: [PUPPET],
  create() {
    let ready = false;
    let gone = 0;
    let last: Pose | null = null;
    return {
      waiting: () => !ready,
      render(f, layer) {
        if (layer === 'person') gone = f.face ? 0 : gone + f.dt;
        const away = gone > AWAY_S;
        if (layer === 'post') {
          const tag = away && ready ? f.picture({ kind: 'text', text: 'Away', style: 'tag' }) : null;
          if (tag) f.sprite(tag, [0.5, 0.88], 0.09, 0, f.amount * f.visible);
          return;
        }
        if (f.face) last = f.face.pose;
        const aspect = f.width / f.height;
        const pose = last ?? { ...UPRIGHT, origin: [aspect / 2, 0.42, 0] };
        const [x, y] = onHead(pose, [0, 1.5, -3]);
        const e = f.face?.expressions;
        const voice = f.params.lips ? f.voice : 0;
        const got = f.avatar({
          avatar: String(f.params.who),
          at: [x, y],
          // From the chin to the top of the hair.
          head: pose.scale * 23 * Number(f.params.size),
          axes: [pose.right, pose.up, pose.front],
          expressions: {
            blinkLeft: e?.blinkLeft ?? 0,
            blinkRight: e?.blinkRight ?? 0,
            jaw: Math.max(e?.jaw ?? 0, voice),
            brow: e?.brow ?? 0,
            smile: e?.smile ?? 0,
            pucker: e?.pucker ?? 0,
            funnel: e?.funnel ?? 0,
          },
          arms: f.params.arms ? readArms(f.found, pose, aspect) : null,
          away,
        });
        ready = got !== null && got.age < STUCK_S;
        if (got) f.recut(PUPPET, { shown: f.visible }, { puppet: got.picture });
      },
    };
  },
};
