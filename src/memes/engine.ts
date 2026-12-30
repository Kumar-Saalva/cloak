import { compile, Utterance, words, type Match, type Matcher, type MemeTrigger } from './match';

/** The user, or somebody else in the call. */
export type Who = 'me' | 'call';

const PER_WINDOW = 8;
const WINDOW_MS = 10_000;
/** Captions repeat what the user's own microphone already set off, a moment later. */
const OWN_ECHO_MS = 6000;
/** The second recogniser, for words on their own, reports the same word a little after or before the first. */
const LONE_ECHO_MS = 2500;

export interface MemeRules {
  triggers: readonly MemeTrigger[];
  cooldownMs: number;
}

/** Turns what is heard into popups: matching, one popup per utterance, and limits against floods. */
export class MemeEngine {
  private rules: MemeRules = { triggers: [], cooldownMs: 1500 };
  private matcher: Matcher = () => [];
  private readonly utterances = new Map<string, Utterance>();
  private readonly last = new Map<string, { at: number; who: Who; lone: boolean }>();
  private recent: number[] = [];

  constructor(
    /** Returns false if the popup could not be shown. */
    private readonly show: (t: MemeTrigger, who: Who) => boolean,
    private readonly now: () => number = () => performance.now(),
  ) {}

  configure(rules: MemeRules): void {
    if (rules.triggers !== this.rules.triggers) this.matcher = compile(rules.triggers);
    this.rules = rules;
  }

  /**
   * `key` names the utterance: later, corrected versions of it have the same key. `restarted` means
   * that its beginning was cut off. `lone`: from the second recogniser.
   */
  hear(
    text: string,
    who: Who,
    key: string,
    restarted = false,
    lone = false,
  ): { words: string[]; matches: Match[] } {
    const heard = words(text);
    const matches = this.matcher(heard);
    const id = `${who}:${lone ? 'lone:' : ''}${key}`;
    let u = this.utterances.get(id);
    if (!u) this.utterances.set(id, (u = new Utterance()));
    // Only the latest few can still change.
    while (this.utterances.size > 20) this.utterances.delete([...this.utterances.keys()][0] ?? '');
    for (const trigger of u.update(matches, restarted)) this.fire(trigger, who, lone);
    return { words: heard, matches };
  }

  private fire(id: string, who: Who, lone: boolean): void {
    const t = this.rules.triggers.find((x) => x.id === id);
    if (!t) return;
    const now = this.now();
    const before = this.last.get(id);
    if (before) {
      const wait = who === 'call' && before.who === 'me' ? OWN_ECHO_MS : this.rules.cooldownMs;
      const echo = lone !== before.lone ? LONE_ECHO_MS : 0;
      if (now - before.at < Math.max(wait, echo)) return;
    }
    this.recent = this.recent.filter((at) => now - at < WINDOW_MS);
    if (this.recent.length >= PER_WINDOW || !this.show(t, who)) return;
    this.recent.push(now);
    this.last.set(id, { at: now, who, lone });
  }
}
