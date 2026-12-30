// Build-time only: collects the WASM runtime and models that get bundled into the package.
import { createHash } from 'node:crypto';
import { cp, mkdir, writeFile, access } from 'node:fs/promises';
import { pack } from './painter/pack.mjs';

const WASM = 'node_modules/@mediapipe/tasks-vision/wasm';
await mkdir('public/wasm', { recursive: true });
await mkdir('public/models', { recursive: true });
// The ES-module build, which both the ML page and the workers can load.
for (const ext of ['js', 'wasm'])
  await cp(`${WASM}/vision_wasm_module_internal.${ext}`, `public/wasm/vision_wasm_module_internal.${ext}`);

// The snap classifier runs in a worker only.
for (const ext of ['js', 'wasm'])
  await cp(
    `node_modules/@mediapipe/tasks-audio/wasm/audio_wasm_module_internal.${ext}`,
    `public/wasm/audio_wasm_module_internal.${ext}`,
  );

await mkdir('public/fonts', { recursive: true });
const EMOJI = 'node_modules/@fontsource/noto-color-emoji';
await cp(`${EMOJI}/files/noto-color-emoji-emoji-400-normal.woff2`, 'public/fonts/noto-color-emoji.woff2');
await cp(`${EMOJI}/LICENSE`, 'public/fonts/OFL.txt');

const MODELS = {
  'face_landmarker.task':
    'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/latest/face_landmarker.task',
  'pose_landmarker_lite.task':
    'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task',

  'selfie_segmenter_landscape.tflite':
    'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter_landscape/float16/latest/selfie_segmenter_landscape.tflite',
  'selfie_multiclass_256x256.tflite':
    'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite',
  'gesture_recognizer.task':
    'https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/latest/gesture_recognizer.task',
  'yamnet.tflite':
    'https://storage.googleapis.com/mediapipe-models/audio_classifier/yamnet/float32/1/yamnet.tflite',
};
const exists = (file) =>
  access(file).then(
    () => true,
    () => false,
  );
/** `make` turns what was downloaded into what is bundled. */
async function download(name, url, make = (bytes) => bytes, tries = 4) {
  const out = `public/models/${name}`;
  if (await exists(out)) return;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await writeFile(out, make(new Uint8Array(await res.arrayBuffer())));
  } catch (e) {
    if (tries <= 1) throw new Error(`${url}: ${e}`, { cause: e });
    await download(name, url, make, tries - 1);
  }
}

// MI-GAN paints the wall behind the user. Only its numbers are bundled, in a smaller form.
const PAINTER = 'https://huggingface.co/andraniksargsyan/migan/resolve/main/migan_pipeline_v2.onnx';
const PAINTER_SHA256 = '6f1f3530a1a2324b19752018ce756088b07973cda8d7d890034ace5c8a48c40b';
const makePainter = (bytes) => {
  if (createHash('sha256').update(bytes).digest('hex') !== PAINTER_SHA256)
    throw new Error('this is not the file that was tested');
  return pack(bytes);
};
await cp('scripts/painter/engine.wasm', 'public/models/wall.wasm');
// Its licence has to come along.
await cp('scripts/painter/LICENSE.txt', 'public/models/wall-LICENSE.txt');
await Promise.all([
  ...Object.entries(MODELS).map(([name, url]) => download(name, url)),
  download('wall.bin', PAINTER, makePainter),
]);
