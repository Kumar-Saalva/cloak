import type { Settings } from '../../shared/types';
import { BUNDLED, PICTURE, type OwnPicture } from './look';

/** Every picture that can be chosen, the bundled ones first. */
export const picturesOf = (own: readonly OwnPicture[] = []): readonly OwnPicture[] => [
  ...BUNDLED.map(([id, name]) => ({ id, name })),
  ...own,
];
/** The one that the user chose last. One that was deleted counts as the first. */
export function chosen(s: Settings): string {
  const { picture } = s.effectParams.remix ?? {};
  return picturesOf(s.remixPictures).find((p) => p.id === picture)?.id ?? PICTURE;
}
/** `what`: an id, or "next". */
export function pick(what: string, s: Settings): string | null {
  const all = picturesOf(s.remixPictures).map((p) => p.id);
  if (what === 'next') return all[(all.indexOf(chosen(s)) + 1) % all.length] ?? null;
  return all.includes(what) ? what : null;
}
/** What to change in the settings for that. */
export const choosing = (picture: string, s: Settings): Partial<Settings> => ({
  effectParams: { ...s.effectParams, remix: { ...s.effectParams.remix, picture } },
});

/**
 * What to say for the pictures. The commands are written like those that switch effects on, so that "stop" and
 * "return" work with them too. `spoken` = a name as it is said.
 */
export const remixPhrases = (
  own: readonly OwnPicture[],
  spoken: (name: string) => string,
): [`on:remix=${string}`, string[]][] => [
  ['on:remix=next', ['next picture', 'remix next', 'remix next picture']],
  ['on:remix=again', ['replay remix', 'remix again']],
  ...picturesOf(own).map(({ id, name }): [`on:remix=${string}`, string[]] => {
    const word = spoken(name);
    return [`on:remix=${id}`, [`remix ${word}`, `remix into ${word}`, `remix me into ${word}`]];
  }),
];
