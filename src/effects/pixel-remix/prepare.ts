import { WorkerClient } from '../../ml/worker-rpc';
import { loadImage } from '../../shared/library';
import { BUNDLED, PICTURE } from './look';
import { measured, type Face, type Portrait } from './portrait';
import { loadPrepared, savePrepared } from './store';

/** A square part of a picture: its left upper corner and side, as fractions of the picture's longer side. */
export type Crop = [x: number, y: number, side: number];
export interface PrepareJob {
  id: number;
  file: Blob;
  /** Null = around the face, or everything. */
  crop: Crop | null;
  /** Leave the person or thing on its background. */
  whole: boolean;
}
export interface Prepared {
  portrait: Portrait;
  crop: Crop;
  person: boolean;
}

/**
 * The bundled pictures come ready: 256 x 256 pixels and cut out, by the worker below from assets/remix/obama.jpg, or
 * drawn like that. Where the face is in it is known from how the worker cuts.
 */
const FACES: Record<string, Face> = { obama: [0.5, 0.306, 0.847] };
async function bundled(name: string): Promise<Portrait> {
  const image = await createImageBitmap(await (await fetch(`/remix/${name}.webp`)).blob());
  const { width: size } = image;
  const g = new OffscreenCanvas(size, size).getContext('2d');
  if (!g) throw new Error('no 2D canvas');
  g.drawImage(image, 0, 0);
  image.close();
  const portrait = measured(size, new Uint8Array(g.getImageData(0, 0, size, size).data.buffer));
  return FACES[name] ? { ...portrait, face: FACES[name] } : portrait;
}

/** For the extension's own pages. Loads its models only for a picture that is new. */
const preparer = new WorkerClient<PrepareJob, Prepared>(
  () => new Worker(new URL('./prepare.worker.ts', import.meta.url), { type: 'module' }),
);
let jobs = 0;
export const prepare = (file: Blob, crop: Crop | null = null, whole = false): Promise<Prepared> =>
  preparer.run({ id: ++jobs, file, crop, whole }, []);
/** Its models go. */
export const preparedAll = (): void => preparer.rest();

export async function portraitOf(picture: string): Promise<Portrait> {
  if (BUNDLED.some(([id]) => id === picture)) return bundled(picture);
  const known = await loadPrepared(picture).catch(() => null);
  if (known) return known;
  const file = await loadImage(picture).catch(() => null);
  // Deleted in the meantime.
  if (!file) return bundled(PICTURE);
  const { portrait } = await prepare(file).finally(preparedAll);
  // It works without, only slower the next time.
  await savePrepared(picture, portrait).catch(() => undefined);
  return portrait;
}
