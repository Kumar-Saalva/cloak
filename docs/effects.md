# Writing an effect

An effect is one object. Put it in a list in `src/effects/` (`background.ts`, `body.ts`, `filters.ts`,
`gestures.ts`, `overlays.ts` or `face.ts`) and it gets its button, its settings, its voice commands ("sunset", "stop
sunset") and a place in the hand-sign menu. Nothing else needs to change.

A filter that is one shader:

```ts
const SUNSET = filter(`
uniform float p_strength;               // the setting called "strength"
vec3 filtered(vec3 c) {                 // c = the picture so far at this point
  return mix(c, c * vec3(1.25, 0.9, 0.7), p_strength);
}`);

post('sunset', 'Sunset', ['sunset', 'golden hour'], SUNSET, {
  strength: { type: 'range', label: 'Strength', min: 0, max: 1, step: 0.1, default: 0.7 },
}),
```

Anything bigger implements `EffectPlugin` from `src/effects/types.ts` directly:

| Field       | Meaning                                                                                                                             |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `layer`     | `face` (on the person, before all else), `background` (behind the person), `person`, `foreground`, or `post` (the finished picture) |
| `models`    | `segmenter`, `hands`, `pose`, `face`: only what is listed runs                                                                      |
| `alsoNeeds` | More models that a setting asks for, as the avatar's arms do                                                                        |
| `params`    | Settings. The panel builds the controls                                                                                             |
| `voice`     | Phrases that start it. "stop" is added for you, and colours if there is a `colour` setting                                          |
| `group`     | Effects in one group replace each other                                                                                             |
| `room`      | Needs the empty room, as "tiny" does                                                                                                |
| `seconds`   | Plays once and ends                                                                                                                 |
| `shaders`   | Compiled before it starts, so that the video does not stall                                                                         |
| `create()`  | Returns `{ render(frame, layer), dispose?(gpu) }`. State lives here                                                                 |

`render` gets the picture so far (`frame.scene`), the cut-out person (`frame.person`), landmarks, the time and
what was written in the air (`frame.drawing`), the strings of Air Strings (`frame.strings`), and drawing helpers: `draw`, `recut`, `points`, `sprite`, `picture`, `past`, and for the `face` layer `retouch` and `lay`. Something new to wear is a shape in `props.ts` and one line in `face.ts`. Multiply by `frame.amount`, which fades
the effect in and out. The person's opacity already includes Cloak's invisibility, so an effect that respects
it cannot give away somebody who has vanished.

`tests/e2e/effects.spec.ts` checks every effect in the list on its own; add its id to the catalogue test in
`tests/unit/effects.test.ts`, and save its picture with `UPDATE_PICTURES=1 pnpm test:pictures`. Look at new pictures before
you commit them: they are in `tests/pictures/reference`.

## Air Strings

- `src/effects/air-strings/strings.ts` is the instrument: hands in, plucks out. It knows no camera, picture or sound.
- `sound.ts` makes each note when it is plucked (about 1 ms), `scales.ts` chooses it.
- `src/audio/instrument.ts` joins both to Cloak Mic. The notes have a volume, a small room and a limiter of their own in
  `mic-pipeline.ts`, and never touch the voice.
- `index.ts` draws the strings.
- An effect with `bothHands` gets both hands in every frame, from the hand model without its sign readers and on the
  graphics chip. A frame that waits gives way to a newer one. Chrome compiles that model once on each computer, when Meet
  opens, because doing it during a call held up the video for five seconds.
- Measured on a laptop with Intel graphics: 17 to 19 looks a second, about 83 ms after the finger. In energy saver mode,
  on battery, 8 to 9 and about 160 ms. On the processor it was only 4 a second then.
