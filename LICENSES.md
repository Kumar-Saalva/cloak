# Bundled third-party work

| Item                                        | Source                                   | Licence                                                                                 |
| ------------------------------------------- | ---------------------------------------- | --------------------------------------------------------------------------------------- |
| MediaPipe Tasks Vision (JS, WASM)           | `@mediapipe/tasks-vision`                | Apache-2.0                                                                              |
| Selfie segmenter (landscape) model          | Google, MediaPipe models                 | Apache-2.0, as stated in its model card                                                 |
| Selfie multiclass 256×256 model             | Google, MediaPipe models                 | Apache-2.0, as stated in its model card                                                 |
| Gesture recognizer model                    | Google, MediaPipe models                 | Hand model: Apache-2.0. Sign classifier: published by Google, its card names no licence |
| MediaPipe Tasks Audio (JS, WASM)            | `@mediapipe/tasks-audio`                 | Apache-2.0                                                                              |
| YAMNet sound classifier model               | Google, MediaPipe models                 | Apache-2.0, as stated in its model card                                                 |
| Snap weights (`snap-weights.json`)          | Own, fitted on FSD50K, ESC-50, Freesound | Some of those clips are CC BY-NC: **not for commercial use**                            |
| Pose landmarker (lite) model                | Google, MediaPipe models                 | Apache-2.0, as stated in its model card                                                 |
| Face landmarker model                       | Google, MediaPipe models                 | Apache-2.0, as stated in its model card                                                 |
| Face mesh (`face-mesh.json`)                | MediaPipe canonical face model           | Apache-2.0                                                                              |
| MI-GAN, which paints the wall (`wall.bin`)  | Picsart AI Research, `migan_pipeline_v2` | MIT, code and weights (text in `public/models/wall-LICENSE.txt`)                        |
| three.js                                    | `three`                                  | MIT                                                                                     |
| three-vrm                                   | `@pixiv/three-vrm`                       | MIT                                                                                     |
| Other sounds (`snap-others.json`)           | Own, numbers from 114 clips of FSD50K    | Only clips under CC0 1.0 (public domain)                                                |
| 20 avatars (`public/avatars`, listed below) | 100Avatars by Polygonal Mind             | CC0 1.0, as stated inside each file                                                     |
| Pictures for Pixel Remix (the other four)   | Cloak (`assets/remix/*.svg`)             | Own work                                                                                |
| Portrait for Pixel Remix (`remix/obama`)    | Pete Souza, White House, 6 December 2012 | Public domain (work of the US government)                                               |
| Noto Color Emoji font                       | `@fontsource/noto-color-emoji`           | SIL Open Font License 1.1 (text in `public/fonts/OFL.txt`)                              |
| Svelte runtime                              | `svelte`                                 | MIT                                                                                     |

Avatars, with their original names: alien (CoolAlien), astronaut (Astronaut), banana (CoolBanana), bunny (CoolBunny), cat (WeirdCat), dinosaur (DinoKid), dog (Kiba), frog (Froggy), girl (Kate), hoodie (Olivia), penguin (ChillPenguin), pumpkin (Pumpkin), robot (Polybot), shark (LilShark), skeleton (Agnes), snowman (Snowy), tiger (CoolTiger), vampire (Dracula), witch (Witch), yeti (YetiDude).
Their small pictures are renders of the same files. The pictures inside the files were made smaller and stored as WebP.

The engine that runs MI-GAN (`wall.wasm`) is Cloak's own. `scripts/painter` has its source and the script that makes
the weights smaller. The photos of rooms it was tried on are from Wikimedia Commons and are not part of Cloak.

Pixel Remix follows an idea of obamify (Spu7Nix, MIT): the same kind of cost for putting a pixel somewhere else. Its
code is Cloak's own and nothing of obamify's code or pictures is in it.

Glasses, hats, the moustache and the masks are Cloak's own, made from formulas in `src/effects/props.ts`.

All sounds, the voice changer and the echo of its big hall are Cloak's own code, except the spoken line for a snap (`sounds/snap-line.ogg`). That was
made with the Kokoro-82M speech model (Apache-2.0) and its stock voice `am_puck`; it is no recording from a film and
no imitation of an actor. The words "I said" that only the speech recogniser hears (`src/triggers/i-said.ts`) were made
with Piper and its `en_GB-vctk-medium` voice, from the VCTK corpus (CC BY 4.0, University of Edinburgh). Test photos are downloaded for local tests only and are
neither committed nor bundled. The accessibility checker `axe-core` (MPL-2.0) is used in tests and is not bundled.

**Do not sell Cloak or anything built on it** unless you first fit the snap weights again without the clips under CC BY-NC.
Everything else in this list allows commercial use.

Sticker packs are not part of Cloak. Whoever makes one needs the consent of the people in it.
