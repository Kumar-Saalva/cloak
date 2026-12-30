/**
 * Just enough ZIP to share meme packs: writes files uncompressed (pictures are already compressed), and
 * reads what common tools make.
 */
export type Files = Map<string, Uint8Array<ArrayBuffer>>;

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
/** Refuses archives that unpack to more than this, by accident or on purpose. */
const MAX_BYTES = 60 * 1024 * 1024;
const MAX_FILES = 200;

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
export function crc32(data: Uint8Array): number {
  let c = ~0;
  for (const b of data) c = (CRC[(c ^ b) & 255] ?? 0) ^ (c >>> 8);
  return ~c >>> 0;
}

export function zip(files: Files): Uint8Array<ArrayBuffer> {
  const parts: Uint8Array[] = [];
  const index: Uint8Array[] = [];
  let offset = 0;
  const header = (fields: [value: number, bytes: 2 | 4][]): Uint8Array => {
    const out = new DataView(new ArrayBuffer(fields.reduce((s, f) => s + f[1], 0)));
    let at = 0;
    for (const [v, n] of fields) {
      if (n === 2) out.setUint16(at, v, true);
      else out.setUint32(at, v, true);
      at += n;
    }
    return new Uint8Array(out.buffer);
  };
  for (const [name, data] of files) {
    const path = new TextEncoder().encode(name);
    // Version 2.0, UTF-8 names, stored, 1 January 1980.
    const shared: [number, 2 | 4][] = [
      [20, 2],
      [0x800, 2],
      [0, 2],
      [0, 2],
      [0x21, 2],
      [crc32(data), 4],
      [data.length, 4],
      [data.length, 4],
      [path.length, 2],
      [0, 2],
    ];
    const local = header([[LOCAL, 4], ...shared]);
    parts.push(local, path, data);
    index.push(header([[CENTRAL, 4], [20, 2], ...shared, [0, 2], [0, 2], [0, 2], [0, 4], [offset, 4]]), path);
    offset += local.length + path.length + data.length;
  }
  const size = index.reduce((s, p) => s + p.length, 0);
  const n = files.size;
  const end = header([
    [END, 4],
    [0, 2],
    [0, 2],
    [n, 2],
    [n, 2],
    [size, 4],
    [offset, 4],
    [0, 2],
  ]);
  const all = [...parts, ...index, end];
  const out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of all) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export async function unzip(data: Uint8Array<ArrayBuffer>): Promise<Files> {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let end = data.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== END) end--;
  if (end < 0) throw new Error('This is not a zip file');
  const files: Files = new Map();
  let at = view.getUint32(end + 16, true);
  let total = 0;
  const count = view.getUint16(end + 10, true);
  if (count > MAX_FILES) throw new Error('Too many files in this zip');
  for (let i = 0; i < count; i++) {
    if (view.getUint32(at, true) !== CENTRAL) throw new Error('This zip file is damaged');
    const method = view.getUint16(at + 10, true);
    const packed = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const [nameLength, extra, comment] = [28, 30, 32].map((o) => view.getUint16(at + o, true)) as [
      number,
      number,
      number,
    ];
    const local = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(data.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + extra + comment;
    if (name.endsWith('/')) continue;
    if ((total += size) > MAX_BYTES) throw new Error('This zip file is too big');
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const body = data.slice(start, start + packed);
    if (method === 0) files.set(name, body);
    else if (method === 8) files.set(name, await inflate(body, size));
    else throw new Error('This zip file uses an unknown compression');
  }
  return files;
}

async function inflate(body: Uint8Array<ArrayBuffer>, size: number): Promise<Uint8Array<ArrayBuffer>> {
  const out = new Uint8Array(size);
  let at = 0;
  const reader = new Blob([body]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    // The stated size is only a claim.
    if (at + value.length > size) throw new Error('This zip file is damaged');
    out.set(value, at);
    at += value.length;
  }
  return out;
}
