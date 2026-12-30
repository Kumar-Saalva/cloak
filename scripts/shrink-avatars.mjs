// Run once for new avatars: makes the pictures inside them WebP, at most 1024 pixels wide. An avatar is never
// drawn bigger than the video, so it looks the same and the download is much smaller. Needs ffmpeg.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

const DIR = 'public/avatars';
const SIZE = 1024;
const QUALITY = 90;
const WEBP = 'EXT_texture_webp';
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;

const padded = (b, fill) => Buffer.concat([b, Buffer.alloc(-b.length & 3, fill)]);
const chunk = (type, data) => {
  const head = Buffer.alloc(8);
  head.writeUInt32LE(data.length, 0);
  head.writeUInt32LE(type, 4);
  return Buffer.concat([head, data]);
};

/**
 * `alpha`: whether the material shows it. Others lose it, because WebP throws away the colour of what is
 * see-through, and the file relies on that colour at the seams.
 */
const shrink = (png, alpha) =>
  execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', '-', '-vf']
      .concat(`${alpha ? '' : 'format=rgb24,'}scale='min(${SIZE},iw)':-1:flags=lanczos`)
      .concat('-pix_fmt', alpha ? 'yuva420p' : 'yuv420p', '-c:v', 'libwebp', '-quality', String(QUALITY))
      .concat('-compression_level', '6', '-f', 'webp', '-'),
    { input: png, maxBuffer: 1 << 26 },
  );

for (const name of readdirSync(DIR).filter((f) => f.endsWith('.vrm'))) {
  const file = readFileSync(`${DIR}/${name}`);
  const jsonSize = file.readUInt32LE(12);
  const gltf = JSON.parse(file.toString('utf8', 20, 20 + jsonSize));
  const bin = file.subarray(20 + jsonSize + 8);
  if (!gltf.images?.some((i) => i.mimeType === 'image/png')) continue;
  const seeThrough = new Set(
    gltf.materials
      .filter((m) => (m.alphaMode ?? 'OPAQUE') !== 'OPAQUE')
      .map((m) => gltf.textures[m.pbrMetallicRoughness?.baseColorTexture?.index]?.source),
  );
  const views = gltf.bufferViews.map((v) =>
    bin.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength),
  );
  gltf.images.forEach((image, i) => {
    if (image.mimeType !== 'image/png') return;
    views[image.bufferView] = shrink(views[image.bufferView], seeThrough.has(i));
    image.mimeType = 'image/webp';
  });
  for (const t of gltf.textures) {
    t.extensions = { ...t.extensions, [WEBP]: { source: t.source } };
    delete t.source;
  }
  for (const list of ['extensionsUsed', 'extensionsRequired'])
    gltf[list] = [...new Set([...(gltf[list] ?? []), WEBP])];
  let at = 0;
  const parts = views.map((v, i) => {
    Object.assign(gltf.bufferViews[i], { byteOffset: at, byteLength: v.length });
    const part = padded(v, 0);
    at += part.length;
    return part;
  });
  gltf.buffers[0].byteLength = at;
  const body = Buffer.concat([
    chunk(JSON_CHUNK, padded(Buffer.from(JSON.stringify(gltf)), 0x20)),
    chunk(BIN_CHUNK, Buffer.concat(parts)),
  ]);
  const head = Buffer.from(file.subarray(0, 12));
  head.writeUInt32LE(12 + body.length, 8);
  writeFileSync(`${DIR}/${name}`, Buffer.concat([head, body]));
  console.log(name, `${Math.round(file.length / 1024)} -> ${Math.round((12 + body.length) / 1024)} KB`);
}
