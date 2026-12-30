import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { MemeEngine, type Who } from '../../src/memes/engine';
import { compile, words, type MemeTrigger } from '../../src/memes/match';
import { merge, readPack, writePack } from '../../src/memes/pack';
import { HOLD_S, IN_S, MAX_COPIES, MemeStage, OUT_S, popScale } from '../../src/memes/stage';
import { unzip, zip } from '../../src/shared/zip';

const image = (id: string, phrases: string[], aliases: string[]): MemeTrigger => ({
  id,
  phrases,
  aliases,
  popup: { type: 'image', id },
  enabled: true,
  sound: false,
});
const emoji = (id: string, phrases: string[], aliases: string[], text: string): MemeTrigger => ({
  ...image(id, phrases, aliases),
  popup: { type: 'emoji', text },
});
const OWN: MemeTrigger[] = [
  emoji('hot-pie', ['hot pie'], ['hot pi', 'hop pie', '^i pie'], '🥧'),
  emoji('gem', ['gem'], [], '💎'),
];
/** Memes with an emoji, and a pack with pictures. */
const ALL: MemeTrigger[] = [
  ...OWN,
  image(
    'zight-brox',
    ['zight brox', 'zight', 'brox'],
    ['zyte', 'zighd', 'brocks', 'brokz', 'zight box', 'zight rocks', 'zight brogs', 'sigh it rocks'],
  ),
  image('ta-da', ['ta da'], ['tah dah', 'tada', 'ta d a', 'ta duh', 'ta dot']),
  image(
    'madagascar',
    ['madagascar', 'madagaskar', 'timbuktu'],
    ['mad a gas car', 'timbaktoo', 'tim buck too', '^him buck too'],
  ),
];
const find = (text: string): string[] => compile(ALL)(words(text)).map((m) => m.id);

describe('matching', () => {
  it('finds every phrase and alias, whatever the case, punctuation and drawn-out letters', () => {
    for (const t of ALL)
      for (const p of [...t.phrases, ...t.aliases]) {
        expect(find(p), p).toEqual([t.id]);
        // "^" is for an alias that counts only as the first words.
        if (!p.startsWith('^')) expect(find(`So, ${p.toUpperCase()}!! okay`), p).toEqual([t.id]);
      }
    expect(find('hoooot piiiie')).toEqual(['hot-pie']);
  });
  it('takes the longest phrase, once', () => {
    expect(find('zight brox')).toEqual(['zight-brox']);
    expect(find('zight and brox')).toEqual(['zight-brox', 'zight-brox']);
  });
  it('forgives one slip in longer words only', () => {
    expect(find('madagescar')).toEqual(['madagascar']);
    expect(find('timbukta')).toEqual(['madagascar']);
    expect(find('gum')).toEqual([]);
  });
  it.each([
    'gems',
    'gemini',
    'a jam',
    'them',
    'the right light at night',
    'my brow',
    'hi there',
    'hit it',
    'two bros',
  ])('"%s" sets off nothing', (text) => expect(find(text)).toEqual([]));
  // How Chrome writes words that it does not know.
  it.each([
    ['Ho T pie', 'hot-pie'],
    ['So I told him ho t pie and then we left', 'hot-pie'],
    ['All hot pie', 'hot-pie'],
    ['I pie', 'hot-pie'],
    ['Zight box', 'zight-brox'],
    ['So I told him sigh it rocks and then we left', 'zight-brox'],
    ['Ta duh', 'ta-da'],
    ['So I told him ta Dot and then we left', 'ta-da'],
    ['Him buck too', 'madagascar'],
    ['Tim buck too', 'madagascar'],
    ['So I told him timbuk tu and then we left', 'madagascar'],
  ])('knows "%s"', (text, id) => expect(find(text)).toEqual([id]));
  it.each([
    'did he leave the light on there',
    'so what am I pie',
    'the night is dark tonight',
    'did I',
    'I like the dot on the map',
    'I told him buck too',
    'a hot pier',
  ])('"%s" is no meme', (text) => expect(find(text)).toEqual([]));
  it('knows a phrase by its sound, if it is long enough to tell', () => {
    expect(find('mad ad gascar')).toEqual(['madagascar']);
    expect(find('oh my God madagasca')).toEqual(['madagascar']);
    expect(find('hot by')).toEqual(['hot-pie']);
    for (const other of [
      'it is hot by noon',
      'so hot by now',
      'jam',
      'game',
      'gum',
      'hot day',
      'are in',
      'light',
    ])
      expect(find(other), other).toEqual([]);
  });
  it('does not take other alphabets for each other', () => {
    const hindi = compile([image('a', ['नमस्ते दोस्त'], [])]);
    expect(hindi(words('नमस्ते दोस्त'))).toHaveLength(1);
    expect(hindi(words('धन्यवाद भाई'))).toHaveLength(0);
  });
  it('skips memes that are switched off', () => {
    expect(compile(ALL.map((t) => ({ ...t, enabled: false })))(words('madagascar'))).toEqual([]);
  });
});

function setup(cooldownMs = 1500): { engine: MemeEngine; shown: string[]; at: (ms: number) => void } {
  let now = 0;
  const shown: string[] = [];
  const engine = new MemeEngine(
    (t, who: Who) => {
      shown.push(`${t.id}/${who}`);
      return true;
    },
    () => now,
  );
  engine.configure({ triggers: ALL, cooldownMs });
  return { engine, shown, at: (ms) => (now = ms) };
}
describe('engine', () => {
  it('fires once per utterance while its text keeps changing', () => {
    const { engine, shown, at } = setup(0);
    ['zi', 'zight', 'zight br', 'zight brox', 'zight brox what', 'Zight brox, what?'].forEach((t, i) => {
      at(i * 2000);
      engine.hear(t, 'me', 'a');
    });
    expect(shown).toEqual(['zight-brox/me']);
    engine.hear('zight brox', 'me', 'b');
    expect(shown).toHaveLength(2);
  });
  it('fires once for a word that both recognisers hear', () => {
    const { engine, shown, at } = setup(0);
    engine.hear('gem', 'me', 'a');
    at(900);
    engine.hear('gem', 'me', 'a', false, true);
    expect(shown).toHaveLength(1);
    at(4000);
    engine.hear('gem', 'me', 'b', false, true);
    expect(shown).toHaveLength(2);
  });
  it('fires again for a word that is said twice', () => {
    const { engine, shown, at } = setup();
    engine.hear('gem', 'me', 'a');
    at(2000);
    engine.hear('gem oh gem', 'me', 'a');
    expect(shown).toHaveLength(2);
  });
  it('waits between two of the same, and never shows more than 8 in 10 seconds', () => {
    const { engine, shown, at } = setup();
    engine.hear('gem', 'me', 'a');
    at(1000);
    engine.hear('gem', 'me', 'b');
    expect(shown).toHaveLength(1);
    const spam = setup(0);
    for (let i = 0; i < 40; i++) {
      spam.at(i * 200);
      spam.engine.hear('gem madagascar', 'call', String(i));
    }
    expect(spam.shown).toHaveLength(8);
    spam.at(10_100);
    spam.engine.hear('gem', 'call', 'later');
    expect(spam.shown).toHaveLength(9);
  });
  it('does not repeat for captions what the own microphone already set off', () => {
    const { engine, shown, at } = setup();
    engine.hear('madagascar', 'me', 'a');
    at(3000);
    engine.hear('You madagascar', 'call', 'captions');
    expect(shown).toEqual(['madagascar/me']);
    at(9000);
    engine.hear('You madagascar Ravi ta da', 'call', 'captions');
    expect(shown).toEqual(['madagascar/me', 'ta-da/call']);
  });
  it('follows captions as old lines scroll away', () => {
    const { engine, shown, at } = setup();
    engine.hear('Ravi madagascar is great', 'call', 'captions');
    at(5000);
    engine.hear('is great and so is', 'call', 'captions', true);
    at(10_000);
    engine.hear('is great and so is madagascar', 'call', 'captions');
    expect(shown).toEqual(['madagascar/call', 'madagascar/call']);
  });
});

describe('popups', () => {
  it('pops past full size and settles, holds, then fades', () => {
    expect(popScale(0)).toBe(0);
    const during = Array.from({ length: 50 }, (_, i) => popScale((i / 50) * IN_S));
    expect(Math.max(...during)).toBeCloseTo(1.15, 1);
    expect(popScale(IN_S)).toBeCloseTo(1, 2);
    const s = { at: [0.5, 0.5] as [number, number], height: 0.3, turn: 0 };
    expect(MemeStage.sticker(s, IN_S + HOLD_S).alpha).toBe(1);
    expect(MemeStage.sticker(s, IN_S + HOLD_S + OUT_S).alpha).toBeCloseTo(0);
  });
  it('shows at most six copies, inside the picture, beside the face', () => {
    const drawn: { at: [number, number]; h: number; turn: number }[] = [];
    for (let run = 0; run < 40; run++) {
      const stage = new MemeStage();
      stage.head = [0.5, 0.2];
      const added = Array.from({ length: 8 }, () => stage.add(ALL[2]!, 0));
      expect(added.filter(Boolean)).toHaveLength(MAX_COPIES);
      if (run % 4 === 0) stage.head = [0.5, 0.2];
      const one = new MemeStage();
      one.head = [0.5, 0.2];
      one.add(ALL[2]!, 0);
      const f = {
        picture: () => ({ width: 512, height: 512, texture: () => null }),
        sprite: (_p: unknown, at: [number, number], h: number, turn: number) => drawn.push({ at, h, turn }),
      };
      one.render(f as never, IN_S);
    }
    for (const { at, h, turn } of drawn) {
      expect(h).toBeGreaterThanOrEqual(0.249);
      expect(h).toBeLessThanOrEqual(0.401);
      expect(Math.abs(turn)).toBeLessThanOrEqual((12.1 * Math.PI) / 180);
      const w = (h * 9) / 16;
      expect(at[0] - w / 2).toBeGreaterThanOrEqual(0);
      expect(at[1] + h / 2).toBeLessThanOrEqual(1);
      // The middle of the face, half a head below its top.
      expect(Math.abs(at[0] - 0.5) < w / 2 && Math.abs(at[1] - 0.33) < h / 2).toBe(false);
    }
  });
  it('does not keep a popup whose picture never loads', () => {
    const stage = new MemeStage();
    stage.add(ALL[2]!, 0);
    for (let t = 0; t < 8; t += 0.5) stage.render({ picture: () => null } as never, t);
    expect(stage.busy).toBe(false);
  });
});

describe('packs', () => {
  const png = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10])], { type: 'image/png' });
  it('survive export and import', async () => {
    const data = await writePack(ALL, () => Promise.resolve(png));
    const saved: Blob[] = [];
    const back = await readPack(data, (f) => Promise.resolve(`new${saved.push(f)}`));
    expect(back.map((t) => [t.id, t.phrases, t.aliases])).toEqual(
      ALL.map((t) => [t.id, t.phrases, t.aliases]),
    );
    expect(saved).toHaveLength(3);
    expect(saved[0]!.type).toBe('image/png');
    expect(merge(OWN, back)).toHaveLength(5);
  });
  it('refuse what is not a pack', async () => {
    const save = (): Promise<string> => Promise.resolve('x');
    await expect(readPack(new Uint8Array(100), save)).rejects.toThrow('not a zip');
    await expect(readPack(zip(new Map([['a.txt', new Uint8Array(3)]])), save)).rejects.toThrow(
      'triggers.json',
    );
    const bad = (json: string): Uint8Array<ArrayBuffer> =>
      zip(new Map([['triggers.json', new TextEncoder().encode(json)]]));
    await expect(readPack(bad('{"triggers":[{"id":1},null]}'), save)).rejects.toThrow('Nothing');
    await expect(readPack(bad('{}'), save)).rejects.toThrow('no list');
  });
  it('reads zips made by other tools', async () => {
    // "hello hello hello hello" deflated by zlib, in a folder.
    const { deflateRawSync } = await import('node:zlib');
    const text = Buffer.from('hello '.repeat(50));
    const stored = zip(new Map([['pack/a.txt', new Uint8Array(deflateRawSync(text))]]));
    const v = new DataView(stored.buffer);
    const central = v.getUint32(stored.length - 6, true);
    v.setUint16(central + 10, 8, true);
    v.setUint32(central + 24, text.length, true);
    expect(new TextDecoder().decode((await unzip(stored)).get('pack/a.txt'))).toBe(text.toString());
  });
  it.skipIf(!existsSync('stickers/custom/triggers.json'))('accept the private sticker pack', async () => {
    const files = new Map<string, Uint8Array<ArrayBuffer>>();
    for (const n of await readdir('stickers/custom'))
      files.set(n, new Uint8Array(await readFile(`stickers/custom/${n}`)));
    const pack = await readPack(zip(files), () => Promise.resolve('x'));
    expect(pack).toHaveLength(5);
    expect(pack.filter((t) => t.popup.type === 'image')).toHaveLength(3);
  });
});
