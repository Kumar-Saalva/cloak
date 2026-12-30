import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { writePack } from '../../src/memes/pack';
import { strip } from '../../src/shared/strip';
import { crc32, unzip } from '../../src/shared/zip';
import { exportSettings, importSettings } from '../../src/state/backup';
import { DEFAULT_SETTINGS } from '../../src/state/settings';

type Bytes = Uint8Array<ArrayBuffer>;
const ascii = (t: string): Bytes => new TextEncoder().encode(t);
const join = (...parts: Uint8Array[]): Bytes => new Uint8Array(Buffer.concat(parts));
const be = (n: number): Bytes => Uint8Array.of(n >>> 24, n >>> 16, n >>> 8, n);
const le = (n: number): Bytes => Uint8Array.of(n, n >>> 8, n >>> 16, n >>> 24);

const PLACE = 'GPS 12.34N 56.78E, taken by Somebody';
const chunk = (name: string, data: Uint8Array): Bytes => {
  const body = join(ascii(name), data);
  return join(be(data.length), body, be(crc32(body)));
};
const pngOf = (...more: Bytes[]): Bytes =>
  join(
    Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10),
    chunk('IHDR', join(be(1), be(1), Uint8Array.of(8, 6, 0, 0, 0))),
    ...more,
    chunk('IDAT', new Uint8Array(deflateSync(Uint8Array.of(0, 255, 0, 0, 255)))),
    chunk('IEND', new Uint8Array()),
  );
const part = (name: string, data: Uint8Array): Bytes =>
  join(ascii(name), le(data.length), data, new Uint8Array(data.length % 2));
const webpOf = (flags: number, ...parts: Bytes[]): Bytes => {
  const body = join(ascii('WEBP'), part('VP8X', join(Uint8Array.of(flags), new Uint8Array(9))), ...parts);
  return join(ascii('RIFF'), le(body.length), body);
};

describe('pictures that are given away', () => {
  it('lose what a phone wrote into a PNG, and stay the same picture', () => {
    const clean = pngOf();
    const dirty = pngOf(
      chunk('tEXt', ascii(`Location\0${PLACE}`)),
      chunk('eXIf', ascii(PLACE)),
      chunk('tIME', new Uint8Array(7)),
    );
    expect(strip(join(dirty, ascii(PLACE)))).toEqual(clean);
    expect(strip(clean)).toEqual(clean);
  });
  it('the same for WebP', () => {
    const image = part('VP8L', Uint8Array.of(1, 2, 3));
    const dirty = webpOf(0b11100, image, part('EXIF', ascii(PLACE)), part('XMP ', ascii(PLACE)));
    expect(strip(dirty)).toEqual(webpOf(0b10000, image));
    const real = new Uint8Array(readFileSync('public/remix/cat.webp'));
    expect(strip(real).length).toBeLessThanOrEqual(real.length);
  });
  it('the same for GIF, which goes on repeating', () => {
    const block = (...b: Uint8Array[]): Bytes =>
      join(...b.map((x) => join(Uint8Array.of(x.length), x)), Uint8Array.of(0));
    const head = join(ascii('GIF89a'), Uint8Array.of(1, 0, 1, 0, 0x80, 0, 0), new Uint8Array(6));
    const loop = join(Uint8Array.of(0x21, 0xff), block(ascii('NETSCAPE2.0'), Uint8Array.of(1, 0, 0)));
    const timing = join(Uint8Array.of(0x21, 0xf9), block(new Uint8Array(4)));
    const image = join(Uint8Array.of(0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2), block(Uint8Array.of(0x44, 1)));
    const end = Uint8Array.of(0x3b);
    const comment = join(Uint8Array.of(0x21, 0xfe), block(ascii(PLACE)));
    const xmp = join(Uint8Array.of(0x21, 0xff), block(ascii('XMP DataXMP'), ascii(PLACE)));
    expect(strip(join(head, comment, loop, xmp, timing, image, end))).toEqual(
      join(head, loop, timing, image, end),
    );
  });
  it('does not pass on a kind of file that it cannot clean', () => {
    expect(() => strip(ascii('<svg>'))).toThrow();
  });
  it('are cleaned in every meme pack', async () => {
    const dirty = pngOf(chunk('tEXt', ascii(PLACE)));
    const meme = {
      id: 'x',
      phrases: ['hello'],
      aliases: [],
      popup: { type: 'image' as const, id: 'x' },
      enabled: true,
      sound: false,
    };
    const pack = await writePack([meme], () => Promise.resolve(new Blob([dirty], { type: 'image/png' })));
    expect(Buffer.from(pack).includes(PLACE)).toBe(false);
    expect([...(await unzip(pack)).values()]).toContainEqual(pngOf());
  });
});

it('a settings file for somebody else tells nothing about the user', () => {
  const mine = {
    ...DEFAULT_SETTINGS,
    fadeMs: 900,
    faceCalibration: { blink: [0.1, 0.9], jaw: [0, 0.7], brow: [0, 0.5], smile: [0, 0.8] } as never,
    memeTriggers: [
      ...DEFAULT_SETTINGS.memeTriggers,
      {
        id: 'q',
        phrases: ['PRIVATE'],
        aliases: [],
        popup: { type: 'emoji' as const, text: 'x' },
        enabled: true,
        sound: false,
      },
    ],
    effectParams: {
      nametag: { name: 'PRIVATE', title: 'PRIVATE', colour: '#123456' },
      brb: { text: 'PRIVATE' },
      remix: { picture: 'PRIVATE', cells: '64' },
    },
    scenes: [
      {
        name: 'work',
        mode: 'none' as const,
        effects: [{ id: 'nametag', params: { name: 'PRIVATE', colour: '#123456' } }],
      },
    ],
    boardSounds: [{ id: 'PRIVATE', name: 'PRIVATE' }],
    remixPictures: [{ id: 'PRIVATE', name: 'PRIVATE' }],
    cameraId: 'PRIVATE',
  };
  const text = exportSettings(mine, true);
  expect(text).not.toContain('PRIVATE');
  expect(text).not.toContain('faceCalibration');
  expect(importSettings(text)).toEqual({
    patch: {
      fadeMs: 900,
      effectParams: { nametag: { colour: '#123456' }, brb: {}, remix: { cells: '64' } },
      scenes: [{ name: 'work', mode: 'none', effects: [{ id: 'nametag', params: { colour: '#123456' } }] }],
    },
    skipped: [],
  });
  // For the user's own other computer it is all there.
  expect(exportSettings(mine)).toContain('faceCalibration');
});
