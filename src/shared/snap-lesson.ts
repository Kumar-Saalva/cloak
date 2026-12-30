/** How much each thing about a sound speaks for a finger snap. */
export interface SnapWeights {
  /** Which general weights it was made from. */
  base: number;
  labels: number[];
  shape: number[];
  bias: number;
}

/** What the sound model says about one sudden sound. The sound itself is not kept. */
export interface SnapSound {
  labels: number[];
  shape: number[];
  /** Whether it passes the strict first step too. */
  strict: boolean;
}

/** How many of the user's snaps, and of their other noises, count as a snap. */
interface Count {
  snaps: number;
  noises: number;
}
export interface SnapLesson {
  of: number;
  before: Count;
  after: Count;
  /** Null if the general weights do as well, which are kept then. */
  weights: SnapWeights | null;
}

/** How far a lesson has come, for the panel. */
export type LessonState =
  | { step: 'snaps'; heard: number; of: number; hint: string }
  | { step: 'noises'; left: number }
  | { step: 'learning' }
  | { step: 'done'; kept: boolean; of: number; before: Count; after: Count }
  | { step: 'failed'; why: string };
