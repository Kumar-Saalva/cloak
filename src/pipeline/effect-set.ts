import { byId, EFFECTS } from '../effects';
import type { Active } from '../effects/runner';
import type { Params } from '../effects/types';

/** Which effects are on. Groups, one-shot effects and tags are handled here, apart from any video. */
export class EffectSet {
  private readonly on = new Map<string, { starts: number; since: number; until: number; extra: Params }>();
  private starts = 0;

  constructor(private readonly now: () => number = () => performance.now()) {}

  get ids(): string[] {
    this.expire();
    return [...this.on.keys()];
  }

  has(id: string): boolean {
    this.expire();
    return this.on.has(id);
  }

  /** Seconds since the effect was switched on. */
  age(id: string): number {
    return (this.now() - (this.on.get(id)?.since ?? this.now())) / 1000;
  }

  /** `extra`: settings for this time only, over the saved ones. Returns false for an unknown effect. */
  start(id: string, extra: Params = {}): boolean {
    const plugin = byId(id);
    if (!plugin) return false;
    if (plugin.group)
      for (const other of this.on.keys())
        if (byId(other)?.group === plugin.group && other !== id) this.on.delete(other);
    this.on.delete(id);
    // A one-shot effect that is started again plays again from its beginning.
    const since = this.now();
    const until = plugin.seconds ? since + plugin.seconds * 1000 : Infinity;
    this.on.set(id, { starts: ++this.starts, since, until, extra });
    return true;
  }

  /** The saved settings count again, because the user has just changed them. */
  settle(id: string): void {
    const known = this.on.get(id);
    if (known) known.extra = {};
  }

  stop(id: string): void {
    this.on.delete(id);
  }

  /** Everything with this tag, or in this group or category. */
  stopAll(what?: string): void {
    for (const p of EFFECTS)
      if (what === undefined || p.tag === what || p.group === what || p.category === what)
        this.on.delete(p.id);
  }

  /** `saved` holds the user's settings per effect. */
  active(saved: Record<string, Params>): Active[] {
    this.expire();
    return [...this.on].map(([id, { starts, extra }]) => ({
      id,
      starts: byId(id)?.seconds ? starts : 0,
      params: { ...saved[id], ...extra },
    }));
  }

  private expire(): void {
    for (const [id, { until }] of this.on) if (this.now() > until) this.on.delete(id);
  }
}
