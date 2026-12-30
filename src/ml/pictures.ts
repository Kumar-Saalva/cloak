import type { PictureRequest } from '../effects/types';
import { CAPTION_LINE } from '../effects/subtitles';
import { loadImage } from '../shared/library';
import type { PictureData } from '../shared/ml-protocol';

const EMOJI_PX = 160;
/** Longest side of stickers and backgrounds. */
const MAX_PX = { sticker: 512, still: 1280 };
const MAX_FRAMES = 60;
const FONT = 'Cloak Emoji';

let font: Promise<unknown> | null = null;
/** Noto Color Emoji, so that emoji look the same on every computer. */
const loadFont = (): Promise<unknown> =>
  (font ??= new FontFace(FONT, 'url(/fonts/noto-color-emoji.woff2)')
    .load()
    .then((f) => document.fonts.add(f)));

type Context = OffscreenCanvasRenderingContext2D;
function canvas(w: number, h: number): Context {
  const g = new OffscreenCanvas(Math.max(1, Math.ceil(w)), Math.max(1, Math.ceil(h))).getContext('2d', {
    willReadFrequently: true,
  });
  if (!g) throw new Error('no 2D canvas');
  return g;
}
const still = (g: Context): PictureData => {
  const { data, width, height } = g.getImageData(0, 0, g.canvas.width, g.canvas.height);
  return { kind: 'frames', width, height, frames: [{ rgba: new Uint8Array(data.buffer), ms: 1000 }] };
};

/** The size a text needs, with room around it. */
function measured(font_: string, text: string): TextMetrics {
  const g = canvas(1, 1);
  g.font = font_;
  return g.measureText(text);
}

async function emoji(text: string): Promise<PictureData> {
  await loadFont();
  const face = `${EMOJI_PX}px "${FONT}"`;
  const m = measured(face, text);
  const pad = EMOJI_PX * 0.06;
  const [left, up] = [m.actualBoundingBoxLeft, m.actualBoundingBoxAscent];
  const g = canvas(left + m.actualBoundingBoxRight + pad * 2, up + m.actualBoundingBoxDescent + pad * 2);
  g.font = face;
  g.fillText(text, left + pad, up + pad);
  return still(g);
}

const TEXT = `"${FONT}", system-ui, "Segoe UI", sans-serif`;
async function text(r: Extract<PictureRequest, { kind: 'text' }>): Promise<PictureData> {
  await loadFont();
  if (r.style === 'big') {
    // Emoji come second here: their font has digits of its own.
    const face = `700 120px system-ui, "Segoe UI", sans-serif, "${FONT}"`;
    const m = measured(face, r.text);
    const g = canvas(m.width + 60, 180);
    g.font = face;
    g.textBaseline = 'middle';
    g.shadowColor = '#000a';
    g.shadowBlur = 18;
    g.shadowOffsetY = 4;
    g.fillStyle = r.colour ?? '#ffffff';
    g.fillText(r.text, 30, 92);
    return still(g);
  }
  const [name, small] = [
    `650 56px ${TEXT.replace(`"${FONT}", `, '')}`,
    '500 32px system-ui, "Segoe UI", sans-serif',
  ];
  const width = Math.max(measured(name, r.text).width, r.small ? measured(small, r.small).width : 0);
  const height = r.small ? 148 : 100;
  const g = canvas(width + 74, height);
  g.beginPath();
  g.roundRect(0, 0, width + 74, height, 18);
  g.clip();
  g.fillStyle = '#12141ae6';
  g.fillRect(0, 0, width + 74, height);
  g.fillStyle = r.colour ?? '#a78bfa';
  g.fillRect(0, 0, 14, height);
  g.textBaseline = 'middle';
  g.font = name;
  g.fillStyle = '#ffffff';
  g.fillText(r.text, 42, 52);
  if (r.small) {
    g.font = small;
    g.fillStyle = '#c4c9d4';
    g.fillText(r.small, 42, 108);
  }
  return still(g);
}

async function caption(r: Extract<PictureRequest, { kind: 'caption' }>): Promise<PictureData> {
  await loadFont();
  const face = (px: number): string =>
    `${r.look === 'bold' ? 800 : 600} ${px}px system-ui, "Segoe UI", sans-serif, "${FONT}"`;
  const edge = r.look === 'box' ? 0 : r.look === 'bold' ? 12 : 8;
  // "Áj" keeps the letters of most languages the same size, whatever the words. Hindi, Thai and others
  // reach higher or lower, and get smaller letters instead of cut ones.
  const [up, down] = [...r.lines, 'Áj'].reduce(
    ([u, d], line) => {
      const m = measured(face(44), line);
      return [Math.max(u, m.actualBoundingBoxAscent), Math.max(d, m.actualBoundingBoxDescent)];
    },
    [0, 0] as [number, number],
  );
  const scale = Math.min(1, (CAPTION_LINE - edge - 2) / (up + down));
  const font = face(44 * scale);
  const widths = r.lines.map((l) => measured(font, l).width);
  const pad = 22;
  const g = canvas(Math.max(...widths) + pad * 2, CAPTION_LINE * r.lines.length);
  g.font = font;
  g.textBaseline = 'alphabetic';
  g.textAlign = 'center';
  g.lineJoin = 'round';
  const middle = g.canvas.width / 2;
  r.lines.forEach((line, i) => {
    const y = CAPTION_LINE * (i + 0.5);
    const base = y + ((up - down) * scale) / 2;
    if (r.look === 'box') {
      g.fillStyle = '#0c0e13d9';
      const w = (widths[i] ?? 0) + pad * 2;
      g.fillRect(middle - w / 2, y - CAPTION_LINE / 2, w, CAPTION_LINE);
    } else {
      g.strokeStyle = '#000000e6';
      g.lineWidth = edge;
      g.strokeText(line, middle, base);
    }
    g.fillStyle = r.colour;
    g.fillText(line, middle, base);
  });
  return still(g);
}

async function image(id: string): Promise<PictureData | null> {
  const file = await loadImage(id);
  if (!file) return null;
  if (file.type.startsWith('video/')) return { kind: 'video', file };
  const decoder =
    file.type === 'image/gif' || file.type === 'image/webp'
      ? new ImageDecoder({ data: await file.arrayBuffer(), type: file.type })
      : null;
  await decoder?.tracks.ready;
  await decoder?.completed;
  const track = decoder?.tracks.selectedTrack;
  if (!decoder || !track || track.frameCount < 2) {
    const bitmap = await createImageBitmap(file);
    const k = Math.min(1, MAX_PX.still / Math.max(bitmap.width, bitmap.height));
    const g = canvas(bitmap.width * k, bitmap.height * k);
    g.drawImage(bitmap, 0, 0, g.canvas.width, g.canvas.height);
    bitmap.close();
    return still(g);
  }
  const frames: { rgba: Uint8Array<ArrayBuffer>; ms: number }[] = [];
  let size = { w: 0, h: 0 };
  // Long animations keep every nth frame, so that they stay whole and small.
  const every = Math.ceil(track.frameCount / MAX_FRAMES);
  for (let i = 0; i < track.frameCount; i += every) {
    const { image: frame } = await decoder.decode({ frameIndex: i });
    const k = Math.min(1, MAX_PX.sticker / 1.6 / Math.max(frame.displayWidth, frame.displayHeight));
    size = { w: Math.ceil(frame.displayWidth * k), h: Math.ceil(frame.displayHeight * k) };
    const g = canvas(size.w, size.h);
    g.drawImage(frame, 0, 0, size.w, size.h);
    frames.push({
      rgba: new Uint8Array(g.getImageData(0, 0, size.w, size.h).data.buffer),
      ms: ((frame.duration ?? 100_000) / 1000) * every,
    });
    frame.close();
  }
  decoder.close();
  return { kind: 'frames', width: size.w, height: size.h, frames };
}

/** Makes a picture for the page. This runs in the extension's frame, which has the font and the files. */
export function makePicture(r: PictureRequest): Promise<PictureData | null> {
  switch (r.kind) {
    case 'emoji':
      return emoji(r.text);
    case 'text':
      return text(r);
    case 'caption':
      return caption(r);
    case 'image':
      return image(r.id);
  }
}
