import type { Box, Gpu, Textures, Uniforms } from '../gl/gpu';
import type { AvatarPose, FoundHand, Mask, Point } from '../shared/ml-protocol';
import type { AirStrings } from './air-strings/strings';
import type { Drawing } from './drawing';
import type { Face } from './face-pose';

/** One setting of an effect. The side panel builds its controls from these. */
export type Param =
  | { type: 'range'; label: string; min: number; max: number; step: number; default: number }
  | { type: 'colour'; label: string; default: string }
  | { type: 'choice'; label: string; options: readonly (readonly [string, string])[]; default: string }
  | { type: 'toggle'; label: string; default: boolean }
  | { type: 'text'; label: string; maxLength: number; default: string };
export type ParamValue = number | string | boolean;
export type Params = Record<string, ParamValue>;
export type ParamSchema = Record<string, Param>;

export type Category = 'face' | 'gesture' | 'body' | 'background' | 'filter' | 'overlay';
/** `segmenter` = the person mask, `hands` = hand landmarks, `pose` = body landmarks, `face` = the face. */
export type Model = 'segmenter' | 'hands' | 'pose' | 'face';
/**
 * Drawing order: `face` changes the person themselves, before anything else sees them; backgrounds go behind the person, `person` changes or accompanies the cut-out person,
 * foregrounds go in front, and `post` changes the finished picture.
 */
export type Layer = 'face' | 'background' | 'person' | 'foreground' | 'post';

export interface Hand {
  /** 21 landmarks as fractions of the picture, followed between model results. */
  points: Point[];
}
export interface PosePoint {
  x: number;
  y: number;
  /** 0..1 */
  visible: number;
}

/** A picture made in the extension's own frame: emoji, text, a sticker, or the user's background. */
export interface Picture {
  width: number;
  height: number;
  /** The texture for time `t` in seconds; animated pictures change. */
  texture(t: number): WebGLTexture;
}
export type PictureRequest =
  | { kind: 'emoji'; text: string }
  | { kind: 'image'; id: string }
  /** `style` picks the look of a line of text; `small` is a second line. */
  | { kind: 'text'; text: string; small?: string; colour?: string; style: 'tag' | 'big' }
  | { kind: 'caption'; lines: string[]; look: 'box' | 'outline' | 'bold'; colour: string };

/** Everything an effect gets for one frame. */
export interface FrameInput {
  gpu: Gpu;
  width: number;
  height: number;
  /** Seconds; keeps growing while the effect is on, and starts at 0. */
  t: number;
  /** Seconds since the last frame. */
  dt: number;
  /** 0..1: fades an effect in after it is switched on and out after it is switched off. */
  amount: number;
  params: Params;
  mask: Mask | null;
  hands: Hand[];
  /** The same as the recogniser saw them last, in space too. */
  found: FoundHand[];
  /** What was written in the air. */
  drawing: Drawing;
  /** The strings that hang in the air. */
  strings: AirStrings;
  /** 33 body landmarks, or null. */
  pose: PosePoint[] | null;
  /** Null while no face is seen. */
  face: Face | null;
  /** 0..1: how far the user is visible at all, 0 for an invisible person. */
  visible: number;
  /** 0..1: how loud the user speaks, or 0 without Cloak Mic. */
  voice: number;
  /** Share of particles to draw, lower on slow computers. */
  particles: number;
  /** The camera picture. */
  frame: WebGLTexture;
  /** The picture so far. */
  readonly scene: WebGLTexture;
  /** The person cut out, as far as they are visible: colour and opacity. */
  readonly person: WebGLTexture;
  /** Replaces the picture so far with what the shader returns. See PRELUDE in glsl.ts for its inputs. */
  draw(fragment: string, uniforms?: Uniforms, textures?: Textures): void;
  /** Replaces the cut-out person. Only for the `person` layer, before the person is put in the picture. */
  recut(fragment: string, uniforms?: Uniforms, textures?: Textures): void;
  /**
   * For the `face` layer: changes the person both in the picture and in their cut-out. The shader reads
   * `picture`, and `power` says how much it may change: less when the person is hardly visible.
   */
  retouch(fragment: string, uniforms?: Uniforms, textures?: Textures): void;
  /** For the `face` layer: lays something on the person, in the picture and in their cut-out. */
  lay(picture: WebGLTexture, box: Box): void;
  /** Tells later effects that the person was resized and moved, in heights of the picture. */
  moveFace(k: number, by: Point): void;
  /** Asks for the avatar in this pose. Returns the newest picture of it, with its age in seconds. */
  avatar(pose: Omit<AvatarPose, 'width' | 'height' | 'dt'>): { picture: WebGLTexture; age: number } | null;
  /** Draws points over the picture; the vertex shader places them by gl_VertexID. */
  points(vertex: string, fragment: string, count: number, uniforms?: Uniforms, additive?: boolean): void;
  /** `at` is the middle and `height` the size, as fractions of the picture's size. */
  sprite(p: Picture, at: Point, height: number, turn?: number, alpha?: number): void;
  /** Null until it is ready. Repeating a request costs nothing. */
  picture(request: PictureRequest): Picture | null;
  /** The user's own background, or null if none is chosen. */
  backdrop(): Picture | null;
  /** The recent past of the cut-out person, oldest last; asking for it is what keeps it being recorded. */
  past(): { picture: WebGLTexture; age: number }[];
}

/** One running effect. State lives here and is thrown away when the effect goes off. */
export interface Effect {
  /** While true the effect stays invisible, or fades out again. */
  waiting?(): boolean;
  /** `layer` matters only to effects that draw in more than one. */
  render(f: FrameInput, layer: Layer): void;
  /** Releases targets and textures made by the effect. */
  dispose?(gpu: Gpu): void;
}

export interface EffectPlugin {
  /** Unique; settings and scenes refer to it. */
  id: string;
  name: string;
  category: Category;
  models: readonly Model[];
  /** What else it needs with these settings. */
  alsoNeeds?(params: Params): readonly Model[];
  /** It follows a single hand, and needs it in every frame. */
  oneHand?: boolean;
  /** It follows both hands, and needs them in every frame. */
  bothHands?: boolean;
  /** One, or a function when it depends on the settings. */
  layer: Layer | ((p: Params) => readonly Layer[]);
  params: ParamSchema;
  /** What to say to switch it on. "stop" plus any of them switches it off. */
  voice: readonly string[];
  /** Effects in the same group replace each other. */
  group?: string;
  /** "stop <tag>" switches off all effects that share it. */
  tag?: string;
  /** Needs a picture of the empty room behind the person. */
  room?: boolean;
  /** Plays for this many seconds and switches itself off. */
  seconds?: number;
  /** Shaders to compile before it starts, so that switching it on does not stall the video. */
  shaders: readonly (string | readonly [vertex: string, fragment: string])[];
  create(): Effect;
}
/** With its place among the effects of its layer: later ones draw over earlier ones. */
export type Registered = EffectPlugin & { readonly order: number };
