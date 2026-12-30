// Builds the private sticker pack from stickers/custom/. Import it in Cloak's panel, under Meme Mode.
// It holds photos of real people: share it only with them, and never publish it.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { strip } from '../src/shared/strip.ts';
import { zip } from '../src/shared/zip.ts';

const FOLDER = 'stickers/custom';
const OUT = 'cloak-stickers.zip';
const names = await readdir(FOLDER).catch(() => []);
if (!names.includes('triggers.json')) throw new Error(`${FOLDER}/triggers.json is missing`);
const read = async (name) => new Uint8Array(await readFile(`${FOLDER}/${name}`));
const files = new Map([['triggers.json', await read('triggers.json')]]);
const { triggers } = JSON.parse(new TextDecoder().decode(files.get('triggers.json')));
// Other files in the folder stay private, and pictures lose the place and time that a phone writes into them.
for (const { id, popup } of triggers) {
  if (popup.type !== 'image') continue;
  if (!names.includes(popup.file)) throw new Error(`${id}: ${popup.file} is missing`);
  files.set(popup.file, strip(await read(popup.file)));
}
const unused = names.filter((n) => !files.has(n));
if (unused.length)
  console.log(`Not in the pack, because triggers.json does not use them: ${unused.join(', ')}`);
await writeFile(OUT, zip(files));
console.log(`${OUT}: ${triggers.length} triggers, ${files.size - 1} pictures`);
