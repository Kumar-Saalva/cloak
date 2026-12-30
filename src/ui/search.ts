import { CATEGORIES, EFFECTS } from '../effects';
import type { Registered } from '../effects/types';
import { normalize } from '../triggers/parser';

/** Effects whose name, spoken words or group have a word that begins like each typed one; names first. */
export function findEffects(typed: string): Registered[] {
  const wanted = normalize(typed);
  if (!wanted.length) return [];
  const fits = (texts: readonly string[]): boolean => {
    const words = texts.flatMap(normalize);
    return wanted.every((w) => words.some((x) => x.startsWith(w)));
  };
  const byName = EFFECTS.filter((e) => fits([e.name]));
  return [
    ...byName,
    ...EFFECTS.filter((e) => !byName.includes(e) && fits([e.name, ...e.voice, CATEGORIES[e.category]])),
  ];
}
