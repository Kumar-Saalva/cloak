import { AVATARS } from '../effects/avatar';
import { BOARD } from '../audio/sounds';
import { isVoice, VOICES, type VoiceName } from '../audio/voices';
import { CATEGORIES, EFFECTS } from '../effects';
import { remixPhrases } from '../effects/pixel-remix/choose';
import type { OwnPicture } from '../effects/pixel-remix/look';
import { SWITCHES, isSwitch } from '../shared/switches';
import type { Intent, Mode, Scene } from '../shared/types';
import { MODES } from '../ui/modes';
import { alike, learn, soundsOf, type Sounds } from './sounds';

/** What recognisers actually return for "cloak", beyond single-letter slips. */
const WAKE = ['cloak', 'cloke', 'clock', 'cloaks', 'cloaked', 'claw', 'clothe'];
/** One slip away from a form of "cloak", but words of commands themselves. */
const NOT_WAKE = new Set(['cloth', 'clothes', 'clone', 'clones', 'close', 'closed', 'lock']);
const FILLER = new Set(
  'please now the me my um uh hey ok okay to a it make start turn on into with can could you i want would give put'.split(
    ' ',
  ),
);

/** The first phrase of each is the one that the panel shows. */
export const MODE_PHRASES: Partial<Record<Intent, string[]>> = {
  vanish: ['vanish', 'finish', 'banish', 'spanish', 'disappear', 'invisible', 'go invisible', 'hide'],
  return: ['return', 'appear', 'reappear', 'come back', 'visible', 'show'],
  ghost: ['ghost', 'ghost mode', 'go ghost'],
  predator: ['predator', 'predator mode'],
  head: ['floating head', 'only head', 'just head'],
  headless: ['headless', 'no head', 'hide head', 'invisible head'],
  hands: ['invisible hands', 'hide hands', 'no hands'],
  clothes: ['invisible clothes', 'hide clothes', 'invisible shirt'],
  chroma: ['magic cloth', 'magic blanket', 'magic sheet'],
  teleport: ['teleport', 'blink'],
  snap: ['snap', 'dust', 'turn dust', 'thanos'],
  capture: ['capture room', 'capture', 'scan room', 'recapture room'],
  normal: ['normal', 'return normal', 'clear all', 'clear effects', 'reset', 'stop all'],
  step: ['step through', 'step in', 'enter portal', 'through portal'],
  erase: [
    'clear drawing',
    'erase',
    'erase drawing',
    'wipe',
    'wipe drawing',
    'clear strings',
    'erase strings',
  ],
  undo: ['undo', 'undo line', 'undo drawing', 'undo string'],
  'memes:on': ['memes', 'meme mode'],
  'memes:off': ['memes off', 'stop memes', 'no memes'],
  'capture:cancel': ['cancel capture', 'stop capture', 'capture off'],
  'voice:none': ['normal voice', 'voice normal', 'voice off', 'real voice'],
  'sound:stop': ['stop sound', 'sound off', 'silence'],
  'stop:weather': ['stop weather', 'clear weather'],
  'stop:filter': ['stop filters', 'no filter', 'clear filters'],
  'stop:backdrop': ['stop background', 'normal background', 'no background', 'real background'],
};

/** Whole commands that Chrome hears as something that does not even sound the same, but always the same thing. */
const MISHEARD: Partial<Record<Intent, string[]>> = {
  'on:bigeyes': ['guys', 'big guys'],
  'on:hearts': ['pots', 'potts', 'parts'],
};

export const COLOURS: Record<string, string> = {
  red: '#ff3b3b',
  orange: '#ff8a1f',
  yellow: '#ffd60a',
  green: '#22e06b',
  blue: '#3b82ff',
  purple: '#8b5cf6',
  pink: '#ff4fa3',
  white: '#ffffff',
  gold: '#fbbf24',
  cyan: '#22d3ee',
};

/** Whether this word is "Cloak", or what recognisers make of it. */
export const isWake = (word: string): boolean => !NOT_WAKE.has(word) && WAKE.some((k) => sameWord(word, k));

/** What recognisers make of "hey" in "hey Cloak". */
const HEY = new Set(['hey', 'hay', 'he', 'hi']);
/** After "hey", also what noise makes of "Cloak": "hey cook vanish", "hey club vanish". */
const NEARLY = /^(?:cl[aeiou]+(?:b|g|ck?|ke?)|(?:c|k|qu)[aeiou]+(?:ck?|ke?)|clue|cork|clerk)$/;
/** The same, but people and things that a call may be about too: only in front of a whole command. */
const PERHAPS = /^(?:[ckg]+h?l[aeiou]+r?(?:b|g|ck?|k|d|p|t|v|s)?e?|cope|quote)$/;
const NAMES = new Set(['claude', 'chloe', 'khloe', 'clara', 'clive', 'clyde', 'klaus', 'glen']);
/** What becomes of "hey Cloak" as a whole. Nobody begins a sentence like that. */
const OPENERS = [
  ['take', 'look'],
  ['pick', 'look'],
  ['take', 'luke'],
];
/** The same, but people do say this: what follows must sound very much like a command. */
const OFTEN_SAID = [
  ['take', 'a', 'look'],
  ['pick', 'a', 'look'],
  ['a', 'quote'],
  ['a', 'quick'],
  ['hey', 'luke'],
  ['pickle'],
  ['pickled'],
  ['peacock'],
];

const named = (word: string, clear: boolean): boolean => isWake(word) || (!clear && NEARLY.test(word));

/**
 * Where the words for Cloak begin, or -1. The name comes first, or after one other word, or anywhere right
 * after "hey": "the magician let his cloak vanish" is not for Cloak. `clear` = the name itself was heard.
 */
function afterWake(words: string[], clear: boolean): number {
  for (let i = words.length - 1; i > 0; i--)
    if (HEY.has(words[i - 1] ?? '') && named(words[i] ?? '', clear)) return i + 1;
  const first = words.slice(0, 2).findIndex(isWake);
  return first < 0 ? -1 : first + 1;
}

/** Where the words begin if this only might be for Cloak, and how much like a command they must sound. */
function perhapsWake(words: string[]): { start: number; least: number } | null {
  const [hey = '', name = ''] = words;
  if (HEY.has(hey) && PERHAPS.test(name) && !NAMES.has(name)) return { start: 2, least: ALIKE };
  const begins = (o: string[]): boolean => o.every((w, i) => w === words[i]);
  const often = OFTEN_SAID.find(begins);
  if (often) return { start: often.length, least: VERY_ALIKE };
  const opener = OPENERS.find(begins);
  return opener ? { start: opener.length, least: ALIKE } : null;
}

/** Whether these words are for Cloak. */
export const isCalled = (words: string[]): boolean => afterWake(words, true) >= 0;

/** Whether something that was said ends with "hey Cloak", so that the command is still to come. */
export const isCall = (words: string[]): boolean =>
  HEY.has(words.at(-2) ?? '') && named(words.at(-1) ?? '', false);

export type Vocabulary = readonly (readonly [Intent, readonly string[]])[];

/** Every phrase that means something: modes, effects with their colours, and the user's scenes. */
export function vocabulary(
  scenes: readonly Scene[] = [],
  sounds: readonly { id: string; name: string }[] = [],
  pictures: readonly OwnPicture[] = [],
): Vocabulary {
  const spoken = (name: string): string => normalize(name).join(' ');
  const effects = EFFECTS.flatMap((e): [Intent, string[]][] => [
    [`on:${e.id}`, [...e.voice]],
    [`off:${e.id}`, e.voice.flatMap((v) => [`stop ${v}`, `${v} off`, `no ${v}`])],
    ...(e.params.colour
      ? Object.entries(COLOURS).map(([word, hex]): [Intent, string[]] => [
          `colour:${e.id}=${hex}`,
          e.voice.map((v) => `${v} ${word}`),
        ])
      : []),
  ]);
  return [
    ...(Object.entries(MODE_PHRASES) as [Intent, string[]][]),
    ...effects,
    ...(Object.entries(MISHEARD) as [Intent, string[]][]),
    ...remixPhrases(pictures, spoken),
    ...Object.entries(VOICES).map(([id, v]): [Intent, readonly string[]] => [
      `voice:${id as VoiceName}`,
      v.voice,
    ]),
    ...[...BOARD, ...sounds].map((s): [Intent, string[]] => [
      `sound:${s.id}`,
      [`sound ${spoken(s.name)}`, `${spoken(s.name)} sound`, `play ${spoken(s.name)}`],
    ]),
    ...AVATARS.map(([id, name]): [Intent, string[]] => [
      `avatar:${id}`,
      [`avatar ${spoken(name)}`, `${spoken(name)} avatar`],
    ]),
    ...Object.entries(SWITCHES).map(([key, s]): [Intent, readonly string[]] => [`set:${key}=on`, s.voice]),
    ...scenes.map((s): [Intent, string[]] => [`scene:${s.name}`, [`scene ${spoken(s.name)}`]]),
  ];
}
const BASIC = vocabulary();

/** What "… return" or "stop …" means after a command that starts something. */
export function opposite(intent: Intent): Intent | null {
  const [verb, rest = ''] = intent.split(/:(.*)/s);
  switch (verb) {
    case 'on':
    case 'colour':
      return `off:${rest.split('=')[0] ?? ''}`;
    case 'scene':
      return `end:${rest}`;
    case 'voice':
      return 'voice:none';
    case 'sound':
      return 'sound:stop';
    case 'avatar':
      return 'off:avatar';
    case 'memes':
      return 'memes:off';
    case 'set':
      return `set:${rest.split('=')[0] ?? ''}=off`;
    case 'capture':
      return 'capture:cancel';
    case 'vanish':
    case 'snap':
    case 'step':
      return 'return';
    default:
      return intent in MODES ? `leave:${intent}` : null;
  }
}

/** With one of these, nothing can be meant to start. */
const NEGATIVE = new Set(['stop', 'off', 'no', 'cancel', 'remove', 'disable', 'without']);
const STARTS = /^(on|colour|scene|set|avatar):|^voice:(?!none)|^sound:(?!stop)/;
/** Those that end whatever is named with them. "No head" is something else. */
const ENDS = new Set(['stop', 'off']);

/** Dice similarity needed to accept a command: one missing word out of two is not enough (0.67). */
const THRESHOLD = 0.75;
/**
 * How alike a command must sound if its words were not recognised, and how much more than any other command.
 * Measured with 606 commands spoken by six voices to Chrome 159: 56 % were understood before, 80 % with this,
 * and nothing started by itself in an hour of other speech.
 */
const ALIKE = 0.62;
const VERY_ALIKE = 0.85;
const CLEARLY = 0.04;
/** What is on is what a "return" is for, and it is not started once more. */
const IS_ON = 0.2;
/** There are ten colours of everything, so one of them is always near. */
const RARE = 0.08;
/** Fewer sounds than this could be anything. */
const LEAST_MASS = 1.6;
const MAX_WORDS = 5;
/** With the key held, people also say "can you please make it rain now". */
const MAX_WORDS_HELD = 10;

export function normalize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/(.)\1{2,}/gu, '$1')
    .split(/\s+/)
    .filter(Boolean);
}

export function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const sub = (prev[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
      row.push(Math.min(sub, (prev[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1));
    }
    prev = row;
  }
  return prev[b.length] ?? 0;
}

/** Recognisers stutter: "vanish vanish vanish", "norm normal". */
const steady = (words: string[]): string[] =>
  words.filter((w, i) => {
    const next = words[i + 1];
    return !next || NEGATIVE.has(w) || !next.startsWith(w);
  });

interface Phrase {
  intent: Intent;
  text: string;
  /** Without the words that carry no meaning. */
  words: string[];
}
interface Spoken extends Sounds {
  intent: Intent;
  /** The command that starts what this one ends. */
  ends?: Intent;
}
/** A vocabulary made ready for looking things up: this runs for every word that is said, on Meet's own page. */
interface Index {
  phrases: Phrase[];
  /** The phrases, by number, in which a word occurs. */
  byWord: Map<string, number[]>;
  /** The words, by length: only those that are as long, or one letter more or less, can be one slip away. */
  byLength: Map<number, string[]>;
  /** Every command as it sounds, also with "return" after it. */
  spoken: Spoken[];
  /** The most words in one phrase: the user's own names can be long. */
  longest: number;
}
const indexes = new WeakMap<Vocabulary, Index>();
function indexOf(known: Vocabulary): Index {
  const ready = indexes.get(known);
  if (ready) return ready;
  const add = <K, V>(to: Map<K, V[]>, key: K, v: V): void => {
    const list = to.get(key);
    if (list) list.push(v);
    else to.set(key, [v]);
  };
  const index: Index = {
    phrases: [],
    byWord: new Map(),
    byLength: new Map(),
    spoken: [],
    longest: 0,
  };
  for (const [intent, phrases] of known)
    for (const text of phrases) {
      const p: Phrase = { intent, text, words: text.split(' ').filter((w) => !FILLER.has(w)) };
      for (const w of new Set(p.words)) {
        if (!index.byWord.has(w)) add(index.byLength, w.length, w);
        add(index.byWord, w, index.phrases.length);
      }
      index.phrases.push(p);
      index.longest = Math.max(index.longest, text.split(' ').length);
      // "stop hearts", "hearts off": the words for that are heard well, and there are hundreds.
      if (intent.startsWith('off:')) continue;
      learn(text);
      index.spoken.push({ intent, ...soundsOf(text) });
      const end = opposite(intent);
      if (!end || /\b(?:return|off|stop|no|normal)\b/.test(text)) continue;
      index.spoken.push({ intent: end, ends: intent, ...soundsOf(`${text} return`) });
    }
  indexes.set(known, index);
  return index;
}
/** The phrases that have a word in common with these, in the order of the vocabulary. */
function candidates(words: string[], { phrases, byWord, byLength }: Index): Phrase[] {
  const found = new Set<number>();
  for (const heard of new Set(words))
    for (const length of [heard.length - 1, heard.length, heard.length + 1])
      for (const w of byLength.get(length) ?? [])
        if (sameWord(heard, w)) for (const i of byWord.get(w) ?? []) found.add(i);
  return [...found].sort((a, b) => a - b).flatMap((i) => phrases[i] ?? []);
}

/** The command that sounds the most like this, if no other one comes near it. */
function soundsLike(
  said: string,
  known: Vocabulary,
  least: number,
  negative: boolean,
  isOn: (intent: Intent) => boolean,
): Intent | null {
  const heard = soundsOf(said);
  if (heard.mass < LEAST_MASS) return null;
  const on = new Map<Intent, boolean>();
  const active = (intent: Intent): boolean => {
    let yes = on.get(intent);
    if (yes === undefined) on.set(intent, (yes = isOn(intent)));
    return yes;
  };
  let best: Intent | null = null;
  let bestScore = 0;
  let next = 0;
  for (const p of indexOf(known).spoken) {
    if (negative && STARTS.test(p.intent)) continue;
    // Less is too little for even the most likely of all, and cannot come near the best one.
    let score = alike(heard, p, least - IS_ON - CLEARLY);
    if (!score) continue;
    if (p.intent.startsWith('colour:')) score -= RARE;
    if (p.ends ? active(p.ends) : active(p.intent)) score += p.ends ? IS_ON : -IS_ON;
    if (p.intent === best) bestScore = Math.max(bestScore, score);
    else if (score > bestScore) {
      next = bestScore;
      bestScore = score;
      best = p.intent;
    } else next = Math.max(next, score);
  }
  return bestScore >= least && bestScore - next >= CLEARLY ? best : null;
}

/** Words of 5+ letters tolerate one slip. Shorter ones must be exact ("hide" is not "side"). */
function sameWord(heard: string, wanted: string): boolean {
  return heard === wanted || (wanted.length >= 5 && editDistance(heard, wanted) <= 1);
}

function similarity(heard: string[], phrase: string[]): number {
  const left = [...heard];
  let hits = 0;
  for (const word of phrase) {
    const i = left.findIndex((h) => sameWord(h, word));
    if (i >= 0) {
      left.splice(i, 1);
      hits++;
    }
  }
  return (2 * hits) / (heard.length + phrase.length);
}

/** "invisible" may be about to become "invisible hands". */
function unfinished(words: string[], intent: Intent, known: Vocabulary): boolean {
  return candidates(words.slice(0, 1), indexOf(known)).some(
    ({ intent: other, words: wanted }) =>
      other !== intent && wanted.length > words.length && words.every((w, i) => sameWord(w, wanted[i] ?? '')),
  );
}

/**
 * Finds a command in a transcript. `needWake` is false while push-to-talk is held, because holding
 * the key already says "this is for Cloak". Until the transcript is `final`, a command that could
 * still grow into a different one is held back.
 */
export function parseCommand(
  text: string,
  needWake: boolean,
  final = true,
  known: Vocabulary = BASIC,
  isOn: (intent: Intent) => boolean = () => false,
): Intent | null {
  let words = steady(normalize(text));
  let least = ALIKE;
  if (needWake) {
    const start = afterWake(words, !final);
    const perhaps = start < 0 && final ? perhapsWake(words) : null;
    if (start < 0 && !perhaps) return null;
    // Without the "hey", "a cloak of invisibility" is just talk.
    if (!HEY.has(words[start - 2] ?? '')) least = VERY_ALIKE;
    words = words.slice(perhaps?.start ?? start);
    if (perhaps) return soundsLike(words.join(' '), known, perhaps.least, false, isOn);
  } else words = words.slice(words.findIndex(isWake) + 1);
  // One more than the longest phrase, for "return" or "stop".
  if (words.length > Math.max(needWake ? MAX_WORDS : MAX_WORDS_HELD, indexOf(known).longest + 1)) return null;
  const said = words.join(' ');
  words = words.filter((w) => !FILLER.has(w));
  if (!words.length) return null;

  const negative = words.some((w) => NEGATIVE.has(w));
  words = words.map((w) => (w === 'cancel' || w === 'remove' || w === 'disable' ? 'stop' : w));
  // "<anything> return" ends that thing and nothing else.
  const last = words.at(-1) ?? '';
  if (words.length > 1 && sameWord(last, 'return')) {
    const named = closest(words.slice(0, -1), known, negative);
    const end = named && opposite(named);
    if (end) return end;
  }
  if (words.some((w) => ENDS.has(w)) && !indexOf(known).phrases.some((p) => p.text === words.join(' '))) {
    const rest = words.filter((w) => !ENDS.has(w));
    const named = rest.length ? closest(rest, known, false) : null;
    // "stop hide" may be about to become "stop hide hands".
    if (named && !final && !ENDS.has(last) && unfinished(rest, named, known)) return null;
    const end = named && opposite(named);
    if (end) return end;
  }
  let best = closest(words, known, negative);
  // Only as the last resort, when nothing more can come. "No thanks" is not "no hands".
  if (!best && final)
    best = soundsLike(said, known, words.includes('no') ? VERY_ALIKE : least, negative, isOn);
  return best && !final && unfinished(words, best, known) ? null : best;
}

/** The command whose phrase has the most words in common with these, if it has enough. */
function closest(words: string[], known: Vocabulary, negative: boolean): Intent | null {
  let best: Intent | null = null;
  let bestScore = 0;
  const said = words.join(' ');
  for (const { intent, text, words: wanted } of candidates(words, indexOf(known))) {
    if (negative && STARTS.test(intent)) continue;
    const score = similarity(words, wanted);
    // An exact word beats a near miss, so "visible" is never taken for "invisible".
    const exact = said === text ? 0.01 : 0;
    if (score >= THRESHOLD && score + exact > bestScore) {
      best = intent;
      bestScore = score + exact;
    }
  }
  return best;
}

/** An intent in words, for messages to the user. */
export function describe(intent: Intent): string {
  const [verb, rest = ''] = intent.split(/:(.*)/s);
  const [id = '', hex] = rest.split('=');
  const name =
    EFFECTS.find((e) => e.id === id)?.name ??
    CATEGORIES[id as keyof typeof CATEGORIES] ??
    (id === 'backdrop' ? 'background' : id);
  switch (verb) {
    case 'on':
    case 'flip':
      return name;
    case 'off':
    case 'stop':
      return `${name} off`;
    case 'scene':
      return `scene ${rest}`;
    case 'end':
      return `scene ${rest} off`;
    case 'voice':
      return isVoice(rest) ? `${VOICES[rest].name} voice` : 'normal voice';
    case 'sound':
      return rest === 'stop'
        ? 'sounds off'
        : `sound: ${BOARD.find((s) => s.id === rest)?.name ?? 'your own'}`;
    case 'avatar':
      return `avatar: ${AVATARS.find(([a]) => a === rest)?.[1] ?? rest}`;
    case 'leave':
      return `${MODES[rest as Exclude<Mode, 'none'>]?.name ?? rest} off`;
    case 'set':
      return `${isSwitch(id) ? SWITCHES[id].name : id} ${hex ?? ''}`;
    case 'capture':
      return rest ? 'room capture off' : 'capture';
    case 'memes':
      return `memes ${rest}`;
    case 'colour':
      return `${name}, ${Object.keys(COLOURS).find((c) => COLOURS[c] === hex) ?? hex ?? ''}`;
    case 'last':
      return 'last effect';
    default:
      return intent;
  }
}
