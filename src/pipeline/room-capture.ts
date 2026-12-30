import type { Plate } from '../gl/room';
import { FrameStack } from './pixels';

/** An odd number has a middle one. */
const FRAMES = 13;
/** Between two of them, so that somebody walking through is not at the same place in half of them. */
const APART_MS = 100;
/** Putting them together is spread over many camera frames, so that the video goes on. */
const WORK_MS = 9;
/** Consecutive empty frames needed, so someone just leaving is not half captured. */
const CLEAR_FRAMES = 5;
/** Mean mask confidence that counts as "nobody here". Relaxed later for rooms with a lifelike poster. */
const STRICT = 0.01;
const RELAXED = 0.03;
const RELAX_AFTER_MS = 5000;
const GIVE_UP_MS = 15_000;

export type CaptureStep = 'waiting' | 'capturing' | 'timeout' | Plate;

/** Takes the empty-room photo once the segmenter agrees that the room is empty. */
export class RoomCapture {
  private readonly stack = new FrameStack();
  private clear = 0;
  private last = -Infinity;

  constructor(private readonly start: number) {}

  step(frame: VideoFrame, coverage: number, now: number): CaptureStep {
    // Everything has been photographed, so nobody has to stay away any longer.
    if (this.stack.count >= FRAMES) return this.finish();
    const elapsed = now - this.start;
    if (coverage > (elapsed > RELAX_AFTER_MS ? RELAXED : STRICT)) {
      // Someone stepped back in: the frames so far may contain them.
      this.clear = 0;
      this.stack.reset();
      return elapsed > GIVE_UP_MS ? 'timeout' : 'waiting';
    }
    if (++this.clear < CLEAR_FRAMES) return 'waiting';
    if (now - this.last >= APART_MS) {
      this.last = now;
      this.stack.add(frame);
    }
    return 'capturing';
  }

  private finish(): CaptureStep {
    const done = this.stack.work(WORK_MS);
    return done ? { ...done, captured: true } : 'capturing';
  }
}
