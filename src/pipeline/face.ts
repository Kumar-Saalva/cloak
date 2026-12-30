import { fitPose, landmark, moved, PointFilter, toHeights, type Face } from '../effects/face-pose';
import type { MlClient } from '../ml/client';
import type { Expressions, FaceResult } from '../shared/ml-protocol';
import type { FrameReader } from './pixels';

/** Small enough to read quickly, and faces are found just as well as in the full picture. */
const FACE_W = 480;
/** The model takes about 14 ms. A frame never waits longer than this for it. */
const WAIT_MS = 60;
/** Without an answer for this long, whatever is worn fades away. */
const LOST_MS = 400;
/** Beyond this a guess about where the head went is worse than none. */
const GUESS_MS = 80;
const FADE_S = 0.12;
const RETRY_MS = 5000;
/** The tip of the nose, as a place in the list of numbers. */
const NOSE = 4 * 3;

/** Finds the face in every frame, and keeps what is known about it. */
export class FaceTracker {
  private readonly filter = new PointFilter();
  private busy = false;
  /** Loading takes a second or two, during which no frame should wait. */
  private loaded = false;
  private pausedUntil = 0;
  private latest: {
    result: FaceResult;
    at: number;
    nose: readonly [number, number];
    /** In fractions of the picture per millisecond. */
    speed: [number, number];
  } | null = null;
  private fresh = false;
  private last: Face | null = null;
  private shown = 0;

  constructor(
    private readonly ml: MlClient,
    private readonly reader: FrameReader,
    private readonly tell: (e: Expressions | null) => void,
    /** Milliseconds from the frame to the answer. */
    private readonly took: (ms: number) => void,
    private readonly failed: (e: unknown) => void,
  ) {}

  /**
   * Resolves once the picture was taken from the frame, with a promise for when the answer is there or when
   * waiting for it is not worth it.
   */
  async detect(frame: VideoFrame, now: number, wait: boolean): Promise<{ done: Promise<void> }> {
    if (this.busy || !this.ml.ready || now < this.pausedUntil) return { done: Promise.resolve() };
    const h = Math.round((FACE_W * frame.displayHeight) / frame.displayWidth);
    const image = await this.reader.read(frame, FACE_W, h);
    this.busy = true;
    const answer = this.ml
      .request('face', { image, timestamp: frame.timestamp / 1000 }, [image.data.buffer], 20_000)
      .then((result) => {
        this.took(performance.now() - now);
        this.loaded = this.fresh = true;
        if (result) this.keep(result, now);
        this.tell(result?.expressions ?? null);
      })
      .catch((e: unknown) => {
        // Optional work: the video goes on without it.
        this.failed(e);
        this.pausedUntil = performance.now() + RETRY_MS;
      })
      .finally(() => {
        this.busy = false;
      });
    const late = new Promise<void>((r) => setTimeout(r, WAIT_MS));
    return { done: this.loaded && wait ? Promise.race([answer, late]) : Promise.resolve() };
  }

  /** `at`: when the frame that it was seen in came. */
  private keep(result: FaceResult, at: number): void {
    const { latest } = this;
    const nose = [result.points[NOSE] ?? 0, result.points[NOSE + 1] ?? 0] as const;
    const dt = latest ? at - latest.at : 0;
    const speed: [number, number] =
      latest && dt > 0 && dt < LOST_MS
        ? [(nose[0] - latest.nose[0]) / dt, (nose[1] - latest.nose[1]) / dt]
        : [0, 0];
    this.latest = { result, at, nose, speed };
  }

  /** The face in this frame. `visible` and `shift` say what a mode makes of the person. */
  current(
    aspect: number,
    now: number,
    dt: number,
    visible: number,
    shift: number,
    fit: (e: Expressions) => Expressions,
  ): Face | null {
    const { latest } = this;
    const seen = latest !== null && now - latest.at < LOST_MS;
    this.shown = Math.min(1, Math.max(0, this.shown + (seen ? dt : -dt) / FADE_S));
    if (!latest || (!seen && this.shown === 0)) {
      this.filter.reset();
      return (this.last = null);
    }
    if (this.fresh || !this.last) {
      this.fresh = false;
      const raw = toHeights(latest.result, aspect);
      const [top, chin] = [10, 152].map((i) => landmark({ points: raw }, i));
      const size = Math.max(0.03, Math.hypot(...top!.map((v, k) => v - chin![k]!)));
      const points = this.filter.next(raw, size, dt);
      this.last = { points, pose: fitPose(points), expressions: fit(latest.result.expressions), shown: 1 };
    }
    const face = { ...this.last, shown: this.shown * visible };
    // 0 when this frame waited for its own answer. Otherwise the head has moved on since.
    const late = Math.min(GUESS_MS, now - latest.at);
    const [x, y] = latest.speed.map((v) => v * late) as [number, number];
    return shift || late ? moved(face, 1, [(shift + x) * aspect, y]) : face;
  }
}
