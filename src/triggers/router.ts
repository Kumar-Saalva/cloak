import type { CommandSource, Intent } from '../shared/types';

/** Recognisers and cameras repeat themselves, so they get a cooldown; deliberate clicks do not. */
const COOLDOWN_MS: Record<CommandSource, number> = {
  voice: 2000,
  gesture: 2000,
  // Mouths open and close quickly, and the watcher has thresholds of its own.
  face: 300,
  snap: 1000,
  hotkey: 250,
  ui: 0,
};

/** The single path from any trigger to an action. */
export class CommandRouter {
  private readonly last = new Map<string, number>();

  constructor(
    private readonly run: (intent: Intent, source: CommandSource) => void,
    private readonly now: () => number = () => performance.now(),
  ) {}

  dispatch(intent: Intent, source: CommandSource): boolean {
    const t = this.now();
    const previous = this.last.get(intent);
    if (previous !== undefined && t - previous < COOLDOWN_MS[source]) return false;
    this.last.set(intent, t);
    this.run(intent, source);
    return true;
  }
}
