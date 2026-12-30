import type { MlClient } from '../ml/client';
import type { AvatarPicture, AvatarPose } from '../shared/ml-protocol';

/** Height of the avatar's picture. It is drawn soft-edged and smooth, so more would hardly show. */
const HEIGHT = 540;
/** Loading a file of some megabytes takes a second or two. */
const LOAD_MS = 20_000;
const FRAME_MS = 3000;
const RETRY_MS = 5000;

/** Asks for one picture of the avatar at a time, and keeps the last one. */
export class AvatarFeed {
  private busy = false;
  private shown: { picture: AvatarPicture; at: number; avatar: string } | null = null;
  private askedAt = 0;
  private pausedUntil = 0;
  /** The one that could not be shown. */
  private failed = '';

  constructor(
    private readonly ml: MlClient,
    private readonly fail: (problem: string) => void,
  ) {}

  next(
    pose: Omit<AvatarPose, 'width' | 'height' | 'dt'>,
    size: { w: number; h: number },
    now: number,
  ): (AvatarPicture & { age: number }) | null {
    const known = this.shown?.avatar === pose.avatar;
    if (!this.busy && this.ml.ready && now > this.pausedUntil) {
      this.busy = true;
      const height = Math.min(HEIGHT, size.h);
      const width = Math.round((height * size.w) / size.h / 2) * 2;
      const dt = Math.min(0.1, (now - this.askedAt) / 1000);
      this.askedAt = now;
      this.ml
        .request('avatar', { pose: { ...pose, width, height, dt } }, [], known ? FRAME_MS : LOAD_MS)
        .then((picture) => {
          this.failed = '';
          this.shown = { picture, at: performance.now(), avatar: pose.avatar };
        })
        .catch((e: unknown) => {
          this.pausedUntil = performance.now() + RETRY_MS;
          // Once is enough, until it has worked again or another one was chosen.
          if (this.failed === pose.avatar) return;
          this.failed = pose.avatar;
          this.fail(e instanceof Error ? e.message : String(e));
        })
        .finally(() => {
          this.busy = false;
        });
    }
    if (!this.shown) return null;
    // Another avatar was chosen: the old one stays until the new one is there.
    const loading = !known && this.failed !== pose.avatar;
    return { ...this.shown.picture, age: loading ? 0 : Math.max(0, now - this.shown.at) / 1000 };
  }
}
