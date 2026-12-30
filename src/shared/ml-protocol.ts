import type { Plate } from '../gl/room';
import type { Fitted, Grey } from '../pipeline/align';
import type { PictureRequest, PosePoint } from '../effects/types';
import type { Portrait } from '../effects/pixel-remix/portrait';
import type { RemixAnswer, RemixAsk } from '../effects/pixel-remix/session';
import type { SnapLesson, SnapSound, SnapWeights } from './snap-lesson';

/**
 * Messages between the hook and the ML iframe. Images travel as raw pixels: transferring a
 * camera-derived ImageBitmap cross-origin froze Meet's page.
 */
export interface StoredPlate {
  key: string;
  width: number;
  height: number;
  rgba: Uint8Array<ArrayBuffer>;
  /** False once it was lined up with a new view, which leaves gaps at the edge. Photos from before have no mark. */
  captured?: boolean;
}

/** Where a model runs: on the processor or on the graphics chip. */
export type Place = 'CPU' | 'GPU';

export type SnapQuestion =
  /** How much does this resemble a snap? `taught` = the user's own weights. */
  | { samples: Float32Array<ArrayBuffer>; rate: number; taught: SnapWeights | null }
  /** Learn from these. `at` = the score from which a sound counts. */
  | { snaps: SnapSound[]; noises: SnapSound[]; at: number };
export type SnapAnswer = (Pick<SnapSound, 'labels' | 'shape'> & { score: number }) | SnapLesson;

export type MlRequest =
  | { type: 'segment'; id: number; image: ImageData; timestamp: number }
  | {
      type: 'gesture';
      id: number;
      image: ImageData;
      timestamp: number;
      place: Place;
      hands: 1 | 2;
      signs: boolean;
    }
  | { type: 'classes'; id: number; image: ImageData; timestamp: number }
  | { type: 'pose'; id: number; image: ImageData; timestamp: number; place: Place }
  /** Remember where the hand and body models run best on this computer. */
  | { type: 'place'; id: number; place: Place }
  | { type: 'face'; id: number; image: ImageData; timestamp: number }
  | { type: 'avatar'; id: number; pose: AvatarPose }
  | { type: 'picture'; id: number; request: PictureRequest }
  | { type: 'snap'; id: number; ask: SnapQuestion }
  /** The sound for a snap: the user's own, or Cloak's if `sound` is empty. */
  | { type: 'line'; id: number; sound: string }
  /** Finds the room in the present view, after the camera has moved. */
  | { type: 'align'; id: number; live: Grey; room: Plate }
  /** Paints what is not known of the room, 512x512 with that in alpha. */
  | { type: 'paint'; id: number; room: Uint8Array<ArrayBuffer> }
  /** Arranges the user's pixels into a picture. */
  | { type: 'remix'; id: number; ask: RemixAsk }
  /** That effect is over. */
  | { type: 'remixEnd'; id: number; key: number }
  /** A picture for it, cut out: a bundled one by name, or the user's own in the library. */
  | { type: 'remixPicture'; id: number; picture: string }
  | { type: 'warm'; id: number }
  | { type: 'savePlate'; id: number; plate: StoredPlate }
  | { type: 'loadPlate'; id: number; key: string }
  | { type: 'clearPlates'; id: number };

export type Point = [number, number];
export type Point3 = [number, number, number];

export interface MaskImage {
  /** Row 0 at the top, 0..255. */
  data: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
}
/** Person confidence. */
export interface Mask extends MaskImage {
  /** Mean confidence, 0..1. */
  coverage: number;
  /** How fast the person moves: 0 = still, 1 = a quarter of their area changed since the last frame. */
  motion: number;
  /** Horizontal extent of the person, 0..1; 0 and 1 when there is none. */
  left: number;
  right: number;
  /** Top centre of the person, as fractions of the frame. */
  head: Point | null;
}
/** Two bytes per pixel: face and hair, then clothes. */
export type ClassMask = MaskImage;
export interface GestureHit {
  name: string;
  score: number;
}

/** A hand as the recogniser sees it. */
export interface FoundHand {
  /** 21 landmarks as fractions of the picture. */
  points: Point[];
  /** The same in space, in metres: right in the picture, down, away from the camera. */
  world: Point3[];
  /** The user's own left or right. */
  side: 'left' | 'right';
}

export interface GestureResult {
  hits: GestureHit[];
  /** 21 landmarks per hand, as fractions of the frame. */
  hands: Point[][];
  /** The same landmarks in space, in metres. */
  world: Point3[][];
  sides: FoundHand['side'][];
}

/** Movements of the face, 0..1. Left and right are the person's own. */
export interface Expressions {
  blinkLeft: number;
  blinkRight: number;
  jaw: number;
  brow: number;
  smile: number;
  pucker: number;
  funnel: number;
}
export interface FaceResult {
  /** 478 landmarks: x and y as fractions of the picture, z in the same units as x. */
  points: Float32Array<ArrayBuffer>;
  expressions: Expressions;
}

/** Where the two halves of an arm point, in the axes of the avatar: right in the picture, up, to the camera. */
export interface Limb {
  upper: Point3;
  lower: Point3;
  /** The hand is next to the head rather than in front of it. */
  beside: boolean;
  /** The hand is at least as high as the chin. */
  high: boolean;
  /** The hand is on the other side of the body. */
  across: boolean;
  hand: {
    /** From the wrist to the fingers. */
    fingers: Point3;
    /** Out of the palm. */
    palm: Point3;
    /** Bend of three joints for each finger, thumb first. */
    curls: number[];
  };
}

/** What the avatar should look like in one frame. */
export interface AvatarPose {
  /** A bundled one by name, or the user's own file in the library. */
  avatar: string;
  width: number;
  height: number;
  /** Seconds since the last frame. */
  dt: number;
  /** Middle of the head and the head's height, in heights of the picture. */
  at: Point;
  head: number;
  /** The axes of the head: right, up, front, in the axes of the picture. */
  axes: [right: number[], up: number[], front: number[]];
  expressions: Expressions;
  /** Left and right, each the user's own. Null = unknown, so it hangs down. */
  arms: [left: Limb | null, right: Limb | null] | null;
  /** Nobody is there: the avatar rests. */
  away: boolean;
}
export interface AvatarPicture {
  width: number;
  height: number;
  /** Premultiplied, and the first row is at the bottom. */
  rgba: Uint8Array<ArrayBuffer>;
}

/** A picture as pixels, or a video as its file. */
export type PictureData =
  | {
      kind: 'frames';
      width: number;
      height: number;
      frames: { rgba: Uint8Array<ArrayBuffer>; ms: number }[];
    }
  | { kind: 'video'; file: Blob };

export interface MlResults {
  segment: Mask;
  gesture: GestureResult;
  classes: ClassMask;
  paint: Uint8Array<ArrayBuffer>;
  remix: RemixAnswer;
  remixEnd: null;
  remixPicture: Portrait;
  /** 33 body landmarks, or null when nobody is seen. */
  pose: PosePoint[] | null;
  /** Null when nobody is seen. */
  face: FaceResult | null;
  avatar: AvatarPicture;
  picture: PictureData | null;
  /** A score from 0 to 1 with what it is made of, or what a lesson has taught. */
  snap: SnapAnswer;
  /** At LINE_RATE. */
  line: Float32Array<ArrayBuffer>;
  align: Fitted;
  /** Where the hand and body models should run, and whether that was measured. */
  warm: { place: Place; tried: boolean };
  place: null;
  savePlate: null;
  loadPlate: StoredPlate | null;
  clearPlates: null;
}
export type MlResponse =
  { id: number; ok: true; result: MlResults[keyof MlResults] } | { id: number; ok: false; error: string };

export const ML_CONNECT = 'cloak:ml-connect';
/** A connection that Chrome closes when the frame crashes, which tells the bridge at once. */
export const ML_ALIVE = 'cloak:ml-alive';
