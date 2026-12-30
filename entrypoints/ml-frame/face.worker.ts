import { FaceLandmarker } from '@mediapipe/tasks-vision';
import { monotonic } from '../../src/ml/segmenter';
import { serve, type ImageJob } from '../../src/ml/worker-rpc';
import type { FaceResult } from '../../src/shared/ml-protocol';

/** On the processor: it takes 14 ms there, and the graphics chip is busy with the person mask. */
async function create(): Promise<(job: ImageJob) => FaceResult | null> {
  const landmarker = await FaceLandmarker.createFromOptions(
    {
      wasmLoaderPath: '/wasm/vision_wasm_module_internal.js',
      wasmBinaryPath: '/wasm/vision_wasm_module_internal.wasm',
    },
    {
      baseOptions: { modelAssetPath: '/models/face_landmarker.task', delegate: 'CPU' },
      runningMode: 'VIDEO',
      numFaces: 1,
      outputFaceBlendshapes: true,
    },
  );
  const stamp = monotonic();
  return ({ image, timestamp }) => {
    const { faceLandmarks, faceBlendshapes } = landmarker.detectForVideo(image, stamp(timestamp));
    const [found] = faceLandmarks;
    if (!found) return null;
    const points = new Float32Array(found.length * 3);
    found.forEach((p, i) => points.set([p.x, p.y, p.z], i * 3));
    const scores = new Map(faceBlendshapes[0]?.categories.map((c) => [c.categoryName, c.score]));
    const of = (...names: string[]): number =>
      names.reduce((sum, name) => sum + (scores.get(name) ?? 0), 0) / names.length;
    return {
      points,
      expressions: {
        blinkLeft: of('eyeBlinkLeft'),
        blinkRight: of('eyeBlinkRight'),
        jaw: of('jawOpen'),
        brow: of('browInnerUp'),
        smile: of('mouthSmileLeft', 'mouthSmileRight'),
        pucker: of('mouthPucker'),
        funnel: of('mouthFunnel'),
      },
    };
  };
}
serve(create(), (r) => (r ? [r.points.buffer] : []));
