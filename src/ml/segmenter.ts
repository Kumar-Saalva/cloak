import { ImageSegmenter } from '@mediapipe/tasks-vision';
import type { ClassMask, Mask } from '../shared/ml-protocol';

/** MediaPipe rejects repeated or decreasing timestamps, which two cameras would produce. */
export function monotonic(): (t: number) => number {
  let last = 0;
  return (t) => (last = Math.max(last + 1, t));
}

const WASM = '/wasm/vision_wasm_module_internal';
const open = (model: string, loader = `${WASM}.js`): Promise<ImageSegmenter> =>
  ImageSegmenter.createFromOptions(
    { wasmLoaderPath: loader, wasmBinaryPath: `${WASM}.wasm` },
    {
      baseOptions: { modelAssetPath: `/models/${model}.tflite`, delegate: 'GPU' },
      runningMode: 'VIDEO',
      outputConfidenceMasks: true,
      outputCategoryMask: false,
    },
  );

/** Share of the person's area that must change between frames to count as full motion. */
const FULL_MOTION = 0.25;
/** Summed confidence that makes a column part of the person: about 6 rows. */
const COLUMN = 6;
/** Height of the slice at the top of the person that is taken for the head. */
const HEAD = 0.15;

/** Turns model output into the mask, plus the few numbers about it that the effects need. */
export function measureMask(
  values: Float32Array,
  width: number,
  height: number,
  previous: Uint8Array | null,
): Mask {
  const data = new Uint8Array(values.length);
  const columns = new Float32Array(width);
  let sum = 0;
  let change = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i] ?? 0;
    sum += v;
    data[i] = v * 255;
    columns[i % width] = (columns[i % width] ?? 0) + v;
    if (previous) change += Math.abs((data[i] ?? 0) - (previous[i] ?? 0));
  }
  // Where the head is: the middle of the topmost slice of the person.
  let top = 0;
  const rowSum = (y: number): number => {
    let s = 0;
    for (let x = 0; x < width; x++) s += (data[y * width + x] ?? 0) / 255;
    return s;
  };
  while (top < height && rowSum(top) < 3) top++;
  let mass = 0;
  let across = 0;
  for (let y = top; y < Math.min(height, top + height * HEAD); y++)
    for (let x = 0; x < width; x++) {
      mass += data[y * width + x] ?? 0;
      across += (data[y * width + x] ?? 0) * (x + 0.5);
    }
  const first = columns.findIndex((c) => c > COLUMN);
  return {
    data,
    width,
    height,
    coverage: sum / data.length,
    // The floor keeps noise in an empty picture from looking like motion.
    motion: Math.min(1, change / 255 / Math.max(sum, data.length * 0.05) / FULL_MOTION),
    left: first < 0 ? 0 : first / width,
    right: first < 0 ? 1 : (columns.findLastIndex((c) => c > COLUMN) + 1) / width,
    head: mass ? [across / mass / width, top / height] : null,
  };
}

export async function createSegmenter(): Promise<(image: ImageData, timestamp: number) => Mask> {
  // In a page, MediaPipe adds its loader as a classic script, which cannot be a module. So the module is
  // loaded here, and MediaPipe gets an empty script. It clears the global after use.
  const url = `${WASM}.js`;
  const loader = (await import(/* @vite-ignore */ url)) as { default: unknown };
  Object.assign(globalThis, { ModuleFactory: loader.default });
  const segmenter = await open('selfie_segmenter_landscape', '/empty.js');
  const stamp = monotonic();
  let previous: Uint8Array | null = null;
  return (image, timestamp) => {
    const result = segmenter.segmentForVideo(image, stamp(timestamp));
    const mask = result.confidenceMasks?.[0];
    if (!mask) throw new Error('no confidence mask');
    const { width, height } = mask;
    const out = measureMask(mask.getAsFloat32Array(), width, height, previous);
    result.close();
    // A copy, since the result itself is transferred away.
    previous = out.data.slice();
    return out;
  };
}

/** Outputs of the multiclass model. */
const HAIR = 1;
const FACE = 3;
const CLOTHES = 4;

/**
 * Body parts. A much bigger model than the person one, so it runs in its own worker and not every frame:
 * about 55 ms on integrated graphics. The CPU needs 375 ms, too slow to follow a head.
 */
export async function createPartSegmenter(): Promise<(image: ImageData, timestamp: number) => ClassMask> {
  const segmenter = await open('selfie_multiclass_256x256');
  const stamp = monotonic();
  return (image, timestamp) => {
    const result = segmenter.segmentForVideo(image, stamp(timestamp));
    const [hair, face, clothes] = [HAIR, FACE, CLOTHES].map((i) => result.confidenceMasks?.[i]);
    if (!hair || !face || !clothes) throw new Error('no class masks');
    const { width, height } = hair;
    const h = hair.getAsFloat32Array();
    const f = face.getAsFloat32Array();
    const c = clothes.getAsFloat32Array();
    const data = new Uint8Array(width * height * 2);
    for (let i = 0; i < h.length; i++) {
      data[i * 2] = Math.min(1, (h[i] ?? 0) + (f[i] ?? 0)) * 255;
      data[i * 2 + 1] = (c[i] ?? 0) * 255;
    }
    result.close();
    return { data, width, height };
  };
}
