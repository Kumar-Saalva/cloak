/**
 * How alike two phrases sound. Speech recognition writes down the likeliest English words, not the likeliest
 * command: "scene winter return" becomes "seen when to return", and "sound snap" becomes "sun snap".
 */

const NUMBERS: Record<string, string> = { '1': 'won', '2': 'to', '4': 'for', '8': 'ate', '10': 'ten' };
/** English spelling to one letter per sound, roughly. C = ch, S = sh, T = th, J = j. */
const SPELLING: readonly (readonly [RegExp, string])[] = [
  [/tion/g, 'Sn'],
  [/igh/g, 'i'],
  [/ght/g, 't'],
  [/ph/g, 'f'],
  [/^kn/, 'n'],
  [/^wr/, 'r'],
  [/wh/g, 'w'],
  [/tch|ch/g, 'C'],
  [/ck/g, 'k'],
  [/sh/g, 'S'],
  [/th/g, 'T'],
  [/dg|j/g, 'J'],
  [/c(?=[eiy])/g, 's'],
  [/c/g, 'k'],
  [/qu/g, 'kw'],
  [/q/g, 'k'],
  [/x/g, 'ks'],
  [/(?<=[^aeiou])e$/, ''],
  [/(?<=[aeiou][^aeiou])e(?=s$)/, ''],
  [/y/g, 'i'],
  [/([aeiou])[aeiouw]+/g, '$1'],
];

/** Sounds that are taken for each other, and how much that counts. 1 is a wholly different sound. */
const ALIKE: readonly (readonly [string, number])[] = [
  ['pb', 0.3],
  ['td', 0.25],
  ['kg', 0.25],
  ['fv', 0.2],
  ['szSCJ', 0.35],
  ['mn', 0.35],
  ['gJ', 0.3],
  ['aeiou', 0.3],
  ['lrw', 0.5],
  ['Ttdfs', 0.5],
  ['tCS', 0.5],
  ['bvfp', 0.6],
  ['ptk', 0.7],
  ['bdg', 0.7],
];
/** The last one is for everything else, such as other alphabets. */
const LETTERS = 'aeioubcdfghjklmnpqrstvwxyzCSTJ?';
const N = LETTERS.length;
const isVowel = (c: string): boolean => 'aeiou'.includes(c);
/** What it counts when a sound is missing or too much. Vowels and soft sounds come and go. */
const LOSS = Float64Array.from(LETTERS, (c) =>
  isVowel(c) ? 0.4 : 'hrw'.includes(c) ? 0.5 : 'td'.includes(c) ? 0.7 : 0.9,
);
/** What it counts when one is heard as the other: a table, because this is looked up a hundred thousand times. */
const SWAP = Float64Array.from({ length: N * N }, (_, i) => {
  const [a = '', b = ''] = [LETTERS[Math.floor(i / N)], LETTERS[i % N]];
  if (a === b) return 0;
  if (isVowel(a) !== isVowel(b)) return 'rlw'.includes(a) || 'rlw'.includes(b) ? 0.8 : 1.2;
  return Math.min(1, ...ALIKE.filter(([g]) => g.includes(a) && g.includes(b)).map(([, cost]) => cost));
});

/** A phrase as it sounds. */
export interface Sounds {
  row: Uint8Array;
  /** How much there is to hear. */
  mass: number;
}

/** The words of commands, which come back whenever a setting changes. */
const written = new Map<string, string>();
const spell = (word: string): string =>
  SPELLING.reduce((s, [from, to]) => s.replace(from, to), NUMBERS[word] ?? word);
export function learn(phrase: string): void {
  for (const w of phrase.split(' ')) if (!written.has(w)) written.set(w, spell(w));
}

/** Without the spaces: recognisers put those in other places. */
export function soundsOf(phrase: string): Sounds {
  const letters = phrase
    .split(' ')
    .map((w) => written.get(w) ?? spell(w))
    .join('')
    .replace(/(.)\1+/g, '$1');
  const row = Uint8Array.from(letters, (c) => {
    const i = LETTERS.indexOf(c);
    return i < 0 ? N - 1 : i;
  });
  return { row, mass: row.reduce((n, c) => n + (LOSS[c] ?? 0), 0) };
}

let prev = new Float64Array(64);
let next = new Float64Array(64);
/** 1 = the same, 0 = nothing in common. Anything below `least` may be given as 0. */
export function alike(a: Sounds, b: Sounds, least: number): number {
  const most = Math.max(a.mass, b.mass);
  const worst = most * (1 - least);
  // The difference in length alone is too much.
  if (Math.abs(a.mass - b.mass) > worst) return 0;
  const { length } = b.row;
  if (prev.length <= length) {
    prev = new Float64Array(2 * length);
    next = new Float64Array(2 * length);
  }
  prev[0] = 0;
  for (let j = 0; j < length; j++) prev[j + 1] = prev[j]! + LOSS[b.row[j]!]!;
  for (const x of a.row) {
    const gone = LOSS[x]!;
    let left = prev[0]! + gone;
    let lowest = left;
    next[0] = left;
    for (let j = 1; j <= length; j++) {
      const y = b.row[j - 1]!;
      left = Math.min(prev[j - 1]! + SWAP[x * N + y]!, prev[j]! + gone, left + LOSS[y]!);
      next[j] = left;
      if (left < lowest) lowest = left;
    }
    if (lowest > worst) return 0;
    [prev, next] = [next, prev];
  }
  return 1 - prev[length]! / most;
}
