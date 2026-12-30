import { GestureRecognizer, HandLandmarker, type HandLandmarkerResult } from '@mediapipe/tasks-vision';
import { monotonic } from '../../src/ml/segmenter';
import { stored } from '../../src/ml/task-file';
import { atPlace, serve, type HandJob } from '../../src/ml/worker-rpc';
import type { GestureResult, Place, Point, Point3 } from '../../src/shared/ml-protocol';

const FILE = '/models/gesture_recognizer.task';
const WASM = {
  wasmLoaderPath: '/wasm/vision_wasm_module_internal.js',
  wasmBinaryPath: '/wasm/vision_wasm_module_internal.wasm',
};
const HOW = {
  runningMode: 'VIDEO',
  // A moving hand is blurred and scores lower. Losing it is worse than a doubtful outline.
  minHandDetectionConfidence: 0.35,
  minHandPresenceConfidence: 0.35,
  minTrackingConfidence: 0.35,
} as const;

const open = (place: Place, numHands: number): Promise<GestureRecognizer> =>
  GestureRecognizer.createFromOptions(WASM, {
    ...HOW,
    baseOptions: { modelAssetPath: FILE, delegate: place },
    numHands,
  });

const stamp = monotonic();
/** How many hands each model looks for. */
const looksFor = new WeakMap<GestureRecognizer, number>();
const recognizer = atPlace((place) => open(place, 2));
/** The same model without the four small ones that name the signs of two hands. For playing, when every moment counts. */
const landmarker = atPlace(async (place) => {
  const all = new Uint8Array(await (await fetch(FILE)).arrayBuffer());
  return HandLandmarker.createFromOptions(WASM, {
    ...HOW,
    baseOptions: { modelAssetBuffer: stored(all, 'hand_landmarker.task'), delegate: place },
    numHands: 2,
  });
});

const landmarks = ({
  landmarks,
  worldLandmarks,
  handedness,
}: HandLandmarkerResult): Omit<GestureResult, 'hits'> => ({
  hands: landmarks.map((hand) => hand.map((p): Point => [p.x, p.y])),
  sides: handedness.map((h) => (h[0]?.categoryName === 'Left' ? 'left' : 'right')),
  world: worldLandmarks.map((hand) => hand.map((p): Point3 => [p.x, p.y, p.z])),
});
const look = async ({ image, timestamp, place, hands: wanted, signs }: HandJob): Promise<GestureResult> => {
  if (!signs) {
    const model = await landmarker(place);
    return { hits: [], ...landmarks(model.detectForVideo(image, stamp(timestamp))) };
  }
  const model = await recognizer(place);
  // With one hand in view and two wanted, it searches the whole picture for the other one every time.
  if (wanted !== (looksFor.get(model) ?? 2)) await model.setOptions({ numHands: wanted });
  looksFor.set(model, wanted);
  const result = model.recognizeForVideo(image, stamp(timestamp));
  return {
    hits: result.gestures.flatMap((g) => (g[0] ? [{ name: g[0].categoryName, score: g[0].score }] : [])),
    ...landmarks(result),
  };
};
serve<HandJob, GestureResult>(Promise.resolve(look));
