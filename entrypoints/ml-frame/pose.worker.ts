import { PoseLandmarker } from '@mediapipe/tasks-vision';
import type { PosePoint } from '../../src/effects/types';
import { monotonic } from '../../src/ml/segmenter';
import { atPlace, serve, type PlacedJob } from '../../src/ml/worker-rpc';

const landmarker = atPlace((place) =>
  PoseLandmarker.createFromOptions(
    {
      wasmLoaderPath: '/wasm/vision_wasm_module_internal.js',
      wasmBinaryPath: '/wasm/vision_wasm_module_internal.wasm',
    },
    {
      baseOptions: { modelAssetPath: '/models/pose_landmarker_lite.task', delegate: place },
      runningMode: 'VIDEO',
      numPoses: 1,
    },
  ),
);
const stamp = monotonic();
const look = async ({ image, timestamp, place }: PlacedJob): Promise<PosePoint[] | null> => {
  const found = (await landmarker(place)).detectForVideo(image, stamp(timestamp)).landmarks[0];
  return found?.map((p) => ({ x: p.x, y: p.y, visible: p.visibility })) ?? null;
};
serve<PlacedJob, PosePoint[] | null>(Promise.resolve(look));
