import { editDistance } from '../triggers/parser';
import { alike, soundsOf, type Sounds } from '../triggers/sounds';

export type Popup = { type: 'emoji'; text: string } | { type: 'image'; id: string };
/** One meme: what to say, and what pops up. Kept in the settings; image files are kept apart. */
export interface MemeTrigger {
  id: string;
  phrases: string[];
  /** Other ways it is written. A leading ^ counts only at the beginning of what was said. */
  aliases: string[];
  popup: Popup;
  enabled: boolean;
  /** Also play a pop into the outgoing sound. */
  sound: boolean;
}

/** Lower case, no punctuation, and no letter more than twice in a row ("aiiight" becomes "aiight"). */
export function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/(.)\1{2,}/gu, '$1$1')
    .split(/\s+/)
    .filter(Boolean);
}
const single = (w: string): string => w.replace(/(.)\1+/gu, '$1');

/**
 * Everyday words that are one slip away from meme slang. They count only when they are written out as a
 * phrase or an alias.
 */
const EVERYDAY = new Set(
  'food fold foil ford void daddy buddy lady lads right light night alight brow bros'.split(' '),
);

/** Words of 4 letters or more may be one slip away, and drawn-out letters do not count. */
export function sameWord(heard: string, wanted: string): boolean {
  if (heard === wanted || single(heard) === single(wanted)) return true;
  return wanted.length >= 4 && heard.length >= 4 && !EVERYDAY.has(heard) && editDistance(heard, wanted) <= 1;
}

/** Phrases shorter than this must have their spaces in the right places ("a way" is not "away"). */
const MIN_JOINED = 5;
/**
 * A phrase also counts when what is written sounds like it: "mad ad gascar" for "madagascar". At this likeness 2861 lines of
 * ordinary speech set off nothing. Only for phrases with this much to hear, since "gem" sounds like "jam"; the
 * shorter ones of those must be all that was said, because "hot pie" sounds like "hot by".
 */
const ALIKE = 0.8;
const LEAST_MASS = 2.8;
const LEAST_MASS_INSIDE = 3;
/** Recognisers put spaces where none belong: "mad a gas car" for "madagascar". */
const MORE_WORDS = 2;

export interface Match {
  id: string;
  /** First word, and the one after the last. */
  from: number;
  to: number;
}

export type Matcher = (heard: string[]) => Match[];

/** Finds triggers in a list of words. Where several fit, the longest phrase wins and is used once. */
export function compile(triggers: readonly MemeTrigger[]): Matcher {
  const phrases = triggers
    .filter((t) => t.enabled)
    .flatMap((t) =>
      [...t.phrases, ...t.aliases].map((p) => {
        const list = words(p);
        const text = list.join(' ');
        return {
          id: t.id,
          words: list,
          joined: single(list.join('')),
          first: p.startsWith('^'),
          // The rules of sound are for English spelling.
          sounds: t.phrases.includes(p) && /^[a-z ]+$/.test(text) ? soundsOf(text) : null,
        };
      }),
    )
    .filter((p) => p.words.length)
    .sort((a, b) => b.words.length - a.words.length);
  return (heard) => {
    const out: Match[] = [];
    for (let i = 0; i < heard.length;) {
      const here = phrases.filter((p) => !p.first || i === 0);
      const fits = (test: (h: string, w: string) => boolean): Match | undefined => {
        const p = here.find(
          (p) => i + p.words.length <= heard.length && p.words.every((w, k) => test(heard[i + k] ?? '', w)),
        );
        return p && { id: p.id, from: i, to: i + p.words.length };
      };
      // An exact phrase beats a similar one of the same length.
      const hit = [fits((h, w) => h === w), fits(sameWord), apart(here, heard, i), sounding(here, heard, i)]
        .filter((m) => m !== undefined)
        .reduce<Match | null>((best, m) => (!best || m.to > best.to ? m : best), null);
      if (hit) out.push(hit);
      i = hit?.to ?? i + 1;
    }
    return out;
  };
}

/** The same letters with the spaces elsewhere: "weld one" is "well done", "mada gascar" is one word. */
function apart(
  phrases: readonly { id: string; joined: string }[],
  heard: string[],
  from: number,
): Match | undefined {
  let letters = '';
  let found: Match | undefined;
  for (let to = from + 1; to <= heard.length && letters.length < 60; to++) {
    letters += heard[to - 1] ?? '';
    const joined = single(letters);
    const p = joined.length >= MIN_JOINED && phrases.find((x) => x.joined === joined);
    if (p) found = { id: p.id, from, to };
  }
  return found;
}

/** What sounds like a phrase. The likest wins. */
function sounding(
  phrases: readonly { id: string; words: string[]; sounds: Sounds | null }[],
  heard: string[],
  from: number,
): Match | undefined {
  let found: Match | undefined;
  let best = ALIKE;
  const parts: Sounds[] = [];
  for (const {
    id,
    words: { length },
    sounds,
  } of phrases) {
    if (!sounds || sounds.mass < LEAST_MASS) continue;
    for (let n = 1; n <= length + MORE_WORDS && from + n <= heard.length; n++) {
      if (sounds.mass < LEAST_MASS_INSIDE && (from > 0 || n < heard.length)) continue;
      const part = (parts[n] ??= soundsOf(heard.slice(from, from + n).join(' ')));
      const like = alike(sounds, part, ALIKE);
      if (like > best || (like === best && !found)) [best, found] = [like, { id, from, to: from + n }];
    }
  }
  return found;
}

/**
 * Watches one text that keeps growing and being corrected, and reports each trigger once per time it was
 * said. It compares how often a trigger occurs with how often it has already been reported.
 */
export class Utterance {
  private readonly reported = new Map<string, number>();

  /** `restarted`: the beginning of the text was cut off, as captions do, so counts may go down. */
  update(matches: readonly Match[], restarted = false): string[] {
    const counts = new Map<string, number>();
    for (const m of matches) counts.set(m.id, (counts.get(m.id) ?? 0) + 1);
    if (restarted)
      for (const [id, n] of this.reported) this.reported.set(id, Math.min(n, counts.get(id) ?? 0));
    const fresh: string[] = [];
    for (const [id, n] of counts) {
      for (let k = this.reported.get(id) ?? 0; k < n; k++) fresh.push(id);
      this.reported.set(id, Math.max(n, this.reported.get(id) ?? 0));
    }
    return fresh;
  }
}
