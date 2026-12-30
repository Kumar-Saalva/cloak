import { AudioClassifier } from '@mediapipe/tasks-audio';
import type { SnapSound, SnapWeights } from '../shared/snap-lesson';
import { snapShape } from './snap-shape';
import { GENERAL, labelsOf, rawScore } from './snap-teacher';

/** Every sound is brought to this peak: a snap across the room is far quieter than one at the mic. */
const PEAK = 0.5;
/** Shorter samples are padded in front with silence to this length, the window the model looks at. */
const WINDOW_S = 1;

/** What the sound model says about a sound. */
export type Heard = Pick<SnapSound, 'labels' | 'shape'>;

/**
 * YAMNet's own "Finger snapping" score misses half of real snaps, so all its labels and the shape of the
 * sound are weighed together. Logistic regression, fitted on 199 clips of snaps, 576 of other sounds and
 * tongue clicks (FSD50K, ESC-50, Freesound). `taught` are the user's own weights. 0..1.
 */
export const snapScore = (heard: Heard, taught: SnapWeights | null = null): number =>
  1 / (1 + Math.exp(-rawScore(heard, taught ?? GENERAL)));

/** Listens to a sound of up to a second, for `snapScore`. About 6 ms on the CPU. */
export async function createSnapClassifier(): Promise<(samples: Float32Array, rate: number) => Heard> {
  const wasm = '/wasm/audio_wasm_module_internal';
  const model = await AudioClassifier.createFromOptions(
    { wasmLoaderPath: `${wasm}.js`, wasmBinaryPath: `${wasm}.wasm` },
    { baseOptions: { modelAssetPath: '/models/yamnet.tflite' } },
  );
  return (samples, rate) => {
    const sound = new Float32Array(rate * WINDOW_S);
    const recent = samples.subarray(Math.max(0, samples.length - sound.length));
    let loudest = 1e-4;
    // The snap itself is in the last 0.3 s; something louder before it must not set the level.
    for (const v of recent.subarray(-Math.round(rate * 0.3))) loudest = Math.max(loudest, Math.abs(v));
    const start = sound.length - recent.length;
    recent.forEach((v, i) => (sound[start + i] = Math.max(-1, Math.min(1, (v * PEAK) / loudest))));
    const labels = new Map<string, number>();
    for (const r of model.classify(sound, rate))
      for (const k of r.classifications[0]?.categories ?? [])
        labels.set(k.categoryName, Math.max(labels.get(k.categoryName) ?? 0, k.score));
    return { labels: labelsOf(labels), shape: snapShape(sound, rate) };
  };
}
