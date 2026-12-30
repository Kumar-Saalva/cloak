import { FaceLandmarker, ImageSegmenter } from '@mediapipe/tasks-vision';
import { serve } from '../../ml/worker-rpc';
import { FEATURE, measured, type Face } from './portrait';
import type { Crop, Prepared, PrepareJob } from './prepare';

/** Pixels of the prepared square. */
const SIZE = 256;
/** Long enough for the face model. */
const LOOK = 1024;
/** Around a face, in heights from the chin to the brow: how large the square is, and where the brow is in it. */
const CLOSE = 1.85;
const ABOVE = 0.36;
/** Outlines of the eyes with their brows, and of the mouth, as numbers of face landmarks. */
const FEATURES = [
  [33, 246, 161, 160, 159, 158, 157, 173, 133, 155, 154, 153, 145, 144, 163, 7],
  [362, 398, 384, 385, 386, 387, 388, 466, 263, 249, 390, 373, 374, 380, 381, 382],
  [70, 63, 105, 66, 107, 55, 65, 52, 53, 46],
  [336, 296, 334, 293, 300, 276, 283, 282, 295, 285],
  [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146],
];
/** Less of the picture than this is no subject. */
const SMALL = 0.03;

const FILES = {
  wasmLoaderPath: '/wasm/vision_wasm_module_internal.js',
  wasmBinaryPath: '/wasm/vision_wasm_module_internal.wasm',
};
type Box = [x: number, y: number, side: number];

/** On the processor, since the graphics chip has the video to do. Both are needed for a moment only. */
async function create(): Promise<(job: PrepareJob) => Promise<Prepared>> {
  const faces = await FaceLandmarker.createFromOptions(FILES, {
    baseOptions: { modelAssetPath: '/models/face_landmarker.task', delegate: 'CPU' },
    runningMode: 'IMAGE',
    numFaces: 1,
  });
  // Each start takes this away, and the file that sets it runs only once.
  const loader = (await import(/* @vite-ignore */ FILES.wasmLoaderPath)) as { default: unknown };
  Object.assign(globalThis, { ModuleFactory: loader.default });
  const parts = await ImageSegmenter.createFromOptions(FILES, {
    baseOptions: { modelAssetPath: '/models/selfie_multiclass_256x256.tflite', delegate: 'CPU' },
    runningMode: 'IMAGE',
    outputConfidenceMasks: true,
    outputCategoryMask: false,
  });
  const cut = (from: ImageBitmap, [x, y, side]: Box, size: number): ImageData => {
    const g = new OffscreenCanvas(size, size).getContext('2d', { willReadFrequently: true });
    if (!g) throw new Error('no 2D canvas');
    g.imageSmoothingQuality = 'high';
    g.drawImage(
      from,
      (-x * size) / side,
      (-y * size) / side,
      (from.width * size) / side,
      (from.height * size) / side,
    );
    return g.getImageData(0, 0, size, size);
  };
  /** Where the person is, 0..1 for each pixel of a square. */
  const person = (image: ImageData): Float32Array => {
    const result = parts.segment(image);
    const room = result.confidenceMasks?.[0]?.getAsFloat32Array();
    if (!room) throw new Error('no person mask');
    const out = room.map((v) => 1 - v);
    result.close();
    return out;
  };

  return async ({ file, crop, whole: uncut }) => {
    const whole = await createImageBitmap(file);
    const k = Math.min(1, LOOK / Math.max(whole.width, whole.height));
    const picture = await createImageBitmap(whole, {
      resizeWidth: Math.max(1, Math.round(whole.width * k)),
      resizeHeight: Math.max(1, Math.round(whole.height * k)),
      resizeQuality: 'high',
    });
    whole.close();
    const { width: w, height: h } = picture;
    const long = Math.max(w, h);
    // Square, with the picture in its middle.
    const all: Box = crop
      ? [crop[0] * long, crop[1] * long, crop[2] * long]
      : [(w - long) / 2, (h - long) / 2, long];
    let box = all;
    const [face] = faces.detect(cut(picture, all, LOOK)).faceLandmarks;
    const at = (i: number): [number, number] => [
      all[0] + face![i]!.x * all[2],
      all[1] + face![i]!.y * all[2],
    ];
    if (face && !crop) {
      const [brow, chin] = [at(10), at(152)];
      const height = Math.hypot(brow[0] - chin[0], brow[1] - chin[1]);
      const side = height * CLOSE;
      box = [(brow[0] + chin[0]) / 2 - side / 2, brow[1] - side * ABOVE + height * 0.1, side];
    }
    const image = cut(picture, box, SIZE);
    picture.close();
    const mask = person(image);
    const seen = mask.reduce((n, v) => n + (v > 0.5 ? 1 : 0), 0) / mask.length;
    const { data } = image;
    // A logo or a drawing has no person in it: then its own transparency counts, or all of it.
    const isPerson = !uncut && seen > SMALL;
    if (isPerson)
      for (let i = 0; i < mask.length; i++)
        data[i * 4 + 3] = mask[i]! > 0.5 && data[i * 4 + 3]! > 127 ? 255 : 0;
    else for (let i = 3; i < data.length; i += 4) data[i] = data[i]! > 127 ? 255 : 0;
    const portrait = measured(SIZE, new Uint8Array(data.buffer));
    if (face) {
      const inBox = (i: number): [number, number] => {
        const [x, y] = at(i);
        return [(x - box[0]) / box[2], (y - box[1]) / box[2]];
      };
      const [brow, chin] = [inBox(10), inBox(152)];
      portrait.face = [(brow[0] + chin[0]) / 2, brow[1], chin[1]] satisfies Face;
      mark(
        portrait.rgba,
        FEATURES.map((line) => line.map(inBox)),
      );
    }
    return { portrait, crop: [box[0] / long, box[1] / long, box[2] / long] satisfies Crop, person: isPerson };
  };
}
/** Marks what is inside of these outlines. */
function mark(rgba: Uint8Array, outlines: [number, number][][]): void {
  const g = new OffscreenCanvas(SIZE, SIZE).getContext('2d', { willReadFrequently: true });
  if (!g) return;
  g.lineWidth = SIZE / 64;
  for (const line of outlines) {
    g.beginPath();
    for (const [x, y] of line) g.lineTo(x * SIZE, y * SIZE);
    g.closePath();
    g.fill();
    g.stroke();
  }
  const inside = g.getImageData(0, 0, SIZE, SIZE).data;
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] === 255 && inside[i]! > 127) rgba[i] = FEATURE;
}
serve(create(), (p) => [p.portrait.rgba.buffer]);
