import { strip } from '../shared/strip';
import { unzip, zip, type Files } from '../shared/zip';
import type { MemeTrigger } from './match';

/** triggers.json inside a pack. */
interface PackTrigger {
  id: string;
  phrases: string[];
  aliases?: string[];
  popup: { type: 'emoji'; text: string } | { type: 'image'; file: string };
}

const TYPES: Record<string, string> = { png: 'image/png', gif: 'image/gif', webp: 'image/webp' };
export const IMAGE_TYPES = Object.values(TYPES);
const MAX_TRIGGERS = 100;

const isText = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.trim() !== '' && v.length <= max;
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => isText(x, 60)).slice(0, 40) : []);

/** Checks everything, since packs come from other people. */
function check(v: unknown): PackTrigger[] {
  const list = (v as { triggers?: unknown } | null)?.triggers;
  if (!Array.isArray(list)) throw new Error('triggers.json has no list of triggers');
  return list.slice(0, MAX_TRIGGERS).flatMap((raw: unknown): PackTrigger[] => {
    const t = raw as Partial<PackTrigger> | null;
    const popup = t?.popup as { type?: unknown; text?: unknown; file?: unknown } | undefined;
    const phrases = texts(t?.phrases);
    if (!t || !isText(t.id, 80) || !phrases.length) return [];
    const base = { id: t.id, phrases, aliases: texts(t.aliases) };
    if (popup?.type === 'emoji' && isText(popup.text, 40))
      return [{ ...base, popup: { type: 'emoji', text: popup.text } }];
    if (popup?.type === 'image' && isText(popup.file, 200))
      return [{ ...base, popup: { type: 'image', file: popup.file } }];
    return [];
  });
}

/** Reads a pack; `save` stores one picture and returns its id. Folders inside the zip do not matter. */
export async function readPack(
  data: Uint8Array<ArrayBuffer>,
  save: (file: Blob) => Promise<string>,
): Promise<MemeTrigger[]> {
  return readFiles(await unzip(data), save);
}

export async function readFiles(files: Files, save: (file: Blob) => Promise<string>): Promise<MemeTrigger[]> {
  const json = [...files].find(([name]) => name.split('/').at(-1) === 'triggers.json');
  if (!json) throw new Error('This zip has no triggers.json, so it is not a meme pack');
  const folder = json[0].slice(0, -'triggers.json'.length);
  const out: MemeTrigger[] = [];
  for (const { popup, ...t } of check(JSON.parse(new TextDecoder().decode(json[1])))) {
    const base = { ...t, aliases: t.aliases ?? [], enabled: true, sound: false };
    if (popup.type === 'emoji') {
      out.push({ ...base, popup });
      continue;
    }
    const file = files.get(folder + popup.file);
    const type = TYPES[popup.file.split('.').at(-1)?.toLowerCase() ?? ''];
    if (!file || !type) continue;
    out.push({ ...base, popup: { type: 'image', id: await save(new Blob([file], { type })) } });
  }
  if (!out.length) throw new Error('Nothing in this pack could be used');
  return out;
}

/** For giving away: a photo from a phone can hold the place where it was taken, so that is left out. */
export async function writePack(
  triggers: readonly MemeTrigger[],
  load: (id: string) => Promise<Blob | null>,
): Promise<Uint8Array<ArrayBuffer>> {
  const files: Files = new Map();
  const list: PackTrigger[] = [];
  for (const { id, phrases, aliases, popup } of triggers) {
    if (popup.type === 'emoji') {
      list.push({ id, phrases, aliases, popup });
      continue;
    }
    const image = await load(popup.id);
    if (!image) continue;
    const ending = Object.entries(TYPES).find(([, type]) => type === image.type)?.[0] ?? 'png';
    const file = `${files.size + 1}-${id.replace(/[^\w-]/g, '')}.${ending}`;
    files.set(file, strip(new Uint8Array(await image.arrayBuffer())));
    list.push({ id, phrases, aliases, popup: { type: 'image', file } });
  }
  const json = JSON.stringify({ version: 1, triggers: list }, null, 2);
  files.set('triggers.json', new TextEncoder().encode(json));
  return zip(files);
}

/** Imported triggers replace those with the same id. */
export const merge = (old: readonly MemeTrigger[], added: readonly MemeTrigger[]): MemeTrigger[] => [
  ...old.filter((t) => !added.some((a) => a.id === t.id)),
  ...added,
];
