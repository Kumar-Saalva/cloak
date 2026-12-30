/**
 * Removes what a picture file says besides the picture: where and when it was taken, with which phone, by
 * whom. The picture itself is not touched. For PNG, WebP and GIF, the kinds that memes can have.
 */
type Bytes = Uint8Array<ArrayBuffer>;

const text = (b: Uint8Array, from: number, length: number): string =>
  String.fromCharCode(...b.subarray(from, from + length));
const join = (parts: readonly Uint8Array[]): Bytes => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

export function strip(b: Bytes): Bytes {
  if (text(b, 1, 3) === 'PNG') return png(b);
  if (text(b, 0, 4) === 'RIFF' && text(b, 8, 4) === 'WEBP') return webp(b);
  if (text(b, 0, 3) === 'GIF') return gif(b);
  throw new Error('This kind of picture cannot be cleaned');
}

/** What is needed to show the picture, animated ones too. Every other chunk goes. */
const PNG_KEEP = new Set(
  'IHDR PLTE IDAT IEND tRNS gAMA cHRM sRGB iCCP cICP sBIT bKGD pHYs acTL fcTL fdAT'.split(' '),
);
function png(b: Bytes): Bytes {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const parts = [b.subarray(0, 8)];
  for (let at = 8; at + 12 <= b.length;) {
    const end = at + 12 + v.getUint32(at);
    const name = text(b, at + 4, 4);
    if (PNG_KEEP.has(name)) parts.push(b.subarray(at, end));
    at = end;
    // Some programs hide more behind the end.
    if (name === 'IEND') break;
  }
  return join(parts);
}

const WEBP_KEEP = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF', 'ICCP']);
/** In the VP8X header: "there is Exif", "there is XMP". */
const WEBP_NOTES = 0b1100;
function webp(b: Bytes): Bytes {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const parts = [b.slice(0, 12)];
  for (let at = 12; at + 8 <= b.length;) {
    const size = v.getUint32(at + 4, true);
    const end = at + 8 + size + (size % 2);
    const name = text(b, at, 4);
    if (WEBP_KEEP.has(name)) {
      const chunk = b.slice(at, end);
      if (name === 'VP8X') chunk[8] = (chunk[8] ?? 0) & ~WEBP_NOTES;
      parts.push(chunk);
    }
    at = end;
  }
  const out = join(parts);
  new DataView(out.buffer).setUint32(4, out.length - 8, true);
  return out;
}

const table = (flags: number): number => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
function gif(b: Bytes): Bytes {
  const byte = (at: number): number => b[at] ?? 0;
  /** The end of a list of blocks, each with its length in front. */
  const after = (at: number): number => {
    while (at < b.length && byte(at)) at += byte(at) + 1;
    return at + 1;
  };
  let at = 13 + table(byte(10));
  const parts = [b.subarray(0, at)];
  while (at < b.length) {
    const from = at;
    if (byte(at) === 0x2c) {
      at = after(at + 10 + table(byte(at + 9)) + 1);
      parts.push(b.subarray(from, at));
    } else if (byte(at) === 0x21) {
      at = after(at + 2);
      // Timing, and how often it repeats. Comments and XMP are left out.
      const loop = byte(from + 1) === 0xff && /^(NETSCAPE|ANIMEXTS)/.test(text(b, from + 3, 8));
      if (byte(from + 1) === 0xf9 || loop) parts.push(b.subarray(from, at));
    } else {
      break;
    }
  }
  return join([...parts, Uint8Array.of(0x3b)]);
}
