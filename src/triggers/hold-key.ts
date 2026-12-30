/** Safety net in case the release is lost. The microphone is silent in the call while the key is held. */
export const HOLD_MAX_MS = 30_000;
/** Used when the release cannot be seen: another window or a frame has the keyboard. */
export const HOLD_BLIND_MS = 4000;
/** A quick tap is over before Chrome tells of it, and then a command may still follow. */
const TAP_MS = 400;
/** The window can lose the focus for a moment without the user leaving it. */
const AWAY_MS = 300;

export interface HoldHost {
  /** The key is down or up. */
  onHold(down: boolean): void;
  /** Whether this page gets the keyboard's events now. */
  hasKeyboard(): boolean;
}

/**
 * Push-to-talk. Chrome reports only that a shortcut was pressed, so its release is read from the page: from
 * the key itself, or from any other event that shows that no modifier is held any more, because every
 * shortcut in Chrome has Alt or Ctrl.
 */
export class HoldKey {
  held = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastUp = -Infinity;

  constructor(
    private readonly host: HoldHost,
    private readonly now: () => number = () => performance.now(),
  ) {}

  press(): void {
    const seen = this.host.hasKeyboard() && this.now() - this.lastUp > TAP_MS;
    // Chrome repeats the shortcut while the key is down, which must not make the 30 seconds longer.
    if (this.held) return;
    this.held = true;
    this.timer = setTimeout(() => this.release(), seen ? HOLD_MAX_MS : HOLD_BLIND_MS);
    this.host.onHold(true);
  }

  release(): void {
    clearTimeout(this.timer);
    if (!this.held) return;
    this.held = false;
    this.host.onHold(false);
  }

  keyUp(): void {
    this.lastUp = this.now();
    this.release();
  }

  /** Any event of the page that tells which modifiers are down. */
  modifiers(e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean }): void {
    if (this.held && !e.altKey && !e.ctrlKey && !e.metaKey) this.release();
  }

  /** The window lost the focus. */
  away(): void {
    if (!this.held) return;
    setTimeout(() => {
      if (!this.host.hasKeyboard()) this.release();
    }, AWAY_MS);
  }
}
