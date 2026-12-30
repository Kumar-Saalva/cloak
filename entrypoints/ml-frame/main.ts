import { loadLine } from '../../src/audio/line';
import { createSegmenter } from '../../src/ml/segmenter';
import { makePicture } from '../../src/ml/pictures';
import {
  WorkerClient,
  type AlignJob,
  type HandJob,
  type ImageJob,
  type PaintJob,
  type PlacedJob,
  type SnapJob,
} from '../../src/ml/worker-rpc';
import { clearPlates, loadPlate, savePlate } from '../../src/ml/plate-store';
import { portraitOf } from '../../src/effects/pixel-remix/prepare';
import { endSolver, solve } from '../../src/effects/pixel-remix/solvers';
import type { PosePoint } from '../../src/effects/types';
import type { Plate } from '../../src/gl/room';
import { buffersOf, type Fitted } from '../../src/pipeline/align';
import {
  ML_ALIVE,
  ML_CONNECT,
  type AvatarPicture,
  type AvatarPose,
  type ClassMask,
  type FaceResult,
  type GestureResult,
  type MaskImage,
  type MlRequest,
  type MlResponse,
  type MlResults,
  type PictureData,
  type Place,
  type SnapAnswer,
} from '../../src/shared/ml-protocol';

const segmenter = createSegmenter();
segmenter.catch((e: unknown) => console.error('[cloak] segmenter failed to load', e));

const handWorker = (): WorkerClient<HandJob, GestureResult> =>
  new WorkerClient(() => new Worker(new URL('./gesture.worker.ts', import.meta.url), { type: 'module' }));
const gestures = handWorker();
/** Only for the strings in the air. Apart, so that hand signs go on while it loads. */
const quickHands = handWorker();
const parts = new WorkerClient<ImageJob, ClassMask>(
  () => new Worker(new URL('./parts.worker.ts', import.meta.url), { type: 'module' }),
);
const snaps = new WorkerClient<SnapJob, SnapAnswer>(
  () => new Worker(new URL('./snap.worker.ts', import.meta.url), { type: 'module' }),
  // Learning the user's snap takes a second or two.
  5000,
);
const poses = new WorkerClient<PlacedJob, PosePoint[] | null>(
  () => new Worker(new URL('./pose.worker.ts', import.meta.url), { type: 'module' }),
);
const faces = new WorkerClient<ImageJob, FaceResult | null>(
  () => new Worker(new URL('./face.worker.ts', import.meta.url), { type: 'module' }),
);
const avatars = new WorkerClient<AvatarPose & { id: number }, AvatarPicture>(
  () => new Worker(new URL('./avatar.worker.ts', import.meta.url), { type: 'module' }),
  // Another avatar is loaded in between.
  10_000,
);
const aligner = new WorkerClient<AlignJob, Fitted>(
  () => new Worker(new URL('./align.worker.ts', import.meta.url), { type: 'module' }),
  5000,
);
const painter = new WorkerClient<PaintJob, Uint8Array<ArrayBuffer>>(
  () => new Worker(new URL('./wall.worker.ts', import.meta.url), { type: 'module' }),
  // It works for five seconds, or more on a slow computer.
  40_000,
);
const look = <J extends ImageJob, T>(at: WorkerClient<J, T>, job: J): Promise<T> =>
  at.run(job, [job.image.data.buffer]);

/**
 * With this many threads the processor finds hands as fast as weak graphics chips do, and leaves the chip to
 * the person mask, which every frame waits for.
 */
const MANY_THREADS = 8;
const PLACE = 'place';
async function whereToRun(): Promise<{ place: Place; tried: boolean }> {
  const known = (await chrome.storage.local.get(PLACE))[PLACE] as Place | undefined;
  if (known === 'CPU' || known === 'GPU') return { place: known, tried: true };
  return { place: navigator.hardwareConcurrency >= MANY_THREADS ? 'CPU' : 'GPU', tried: false };
}

/**
 * The first use of the body parts model, or of the hand model on the graphics chip, makes Chrome compile its shaders, which holds up everything that is
 * drawn for some seconds. In the middle of a call that could even show somebody who has vanished. Chrome
 * keeps the result, so this does it once, before anything can be on. A new Chrome has to do it again.
 */
async function prepare(what: 'prepared' | 'preparedHands', use: () => Promise<unknown>): Promise<void> {
  const { [what]: known } = await chrome.storage.local.get(what);
  if (known === navigator.userAgent) return;
  await use();
  await chrome.storage.local.set({ [what]: navigator.userAgent });
}
const prepareParts = (): Promise<void> =>
  prepare('prepared', () => look(parts, { id: -1, timestamp: 0, image: new ImageData(256, 256) }));
const prepareHands = (): Promise<void> =>
  prepare('preparedHands', () => {
    const image = new ImageData(480, 270);
    const job = { id: -1, timestamp: 0, image, hands: 2, signs: false, place: 'GPU' } as const;
    return look(quickHands, job).finally(() => quickHands.rest());
  });

const optional = (e: unknown): void => console.error('[cloak] optional model failed to load', e);

async function handle(req: MlRequest): Promise<MlResults[keyof MlResults]> {
  switch (req.type) {
    case 'segment':
      return (await segmenter)(req.image, req.timestamp);
    case 'gesture':
      return look(req.signs ? gestures : quickHands, req);
    case 'classes':
      return look(parts, req);
    case 'pose':
      return look(poses, req);
    case 'face':
      return look(faces, req);
    case 'avatar':
      return avatars.run({ id: req.id, ...req.pose }, []);
    case 'picture':
      return makePicture(req.request);
    case 'snap':
      return snaps.run({ id: req.id, ...req.ask }, 'samples' in req.ask ? [req.ask.samples.buffer] : []);
    case 'line':
      return loadLine(req.sound);
    case 'align':
      return aligner.run({ id: req.id, live: req.live, room: req.room }, [
        ...buffersOf(req.live),
        req.room.rgba.buffer,
      ]);
    case 'paint':
      return painter.run({ id: req.id, room: req.room }, [req.room.buffer]).finally(() => painter.rest());
    case 'remix':
      return solve(req.id, req.ask);
    case 'remixEnd':
      endSolver(req.key);
      return null;
    case 'remixPicture':
      return portraitOf(req.picture);
    case 'warm': {
      const where = await whereToRun();
      // The first inference on the graphics chip compiles its shaders, which can stall all video for a second.
      // So the person model does it here, before any effect can be on, and the hand model too if it runs
      // there, and the others once on each computer.
      const hands = (): Promise<unknown> =>
        look(gestures, {
          id: -1,
          timestamp: 0,
          image: new ImageData(480, 270),
          hands: 2,
          signs: true,
          place: where.place,
        }).catch(optional);
      // Before the person model starts. After it, one call in four hid things of the cloth's colour behind the user
      // (8 of 33 runs with a towel, and none of 16 in this order). Why is not known.
      await prepareHands().catch(optional);
      const early = where.place === 'GPU' ? hands() : null;
      (await segmenter)(new ImageData(256, 144), 0);
      if (early) await early;
      await prepareParts().catch(optional);
      if (!early) void hands();
      return where;
    }
    case 'place':
      await chrome.storage.local.set({ [PLACE]: req.place });
      return null;
    case 'savePlate':
      await savePlate(req.plate);
      return null;
    case 'loadPlate':
      return loadPlate(req.key);
    case 'clearPlates':
      await clearPlates();
      return null;
  }
}

/** Pixels are handed over rather than copied. */
function buffers(type: MlRequest['type'], result: MlResults[keyof MlResults]): Transferable[] {
  if (type === 'segment' || type === 'classes') return [(result as MaskImage).data.buffer];
  if (type === 'face') return result ? [(result as FaceResult).points.buffer] : [];
  if (type === 'avatar') return [(result as AvatarPicture).rgba.buffer];
  if (type === 'align') return result && result !== 'same' ? [(result as Plate).rgba.buffer] : [];
  if (type === 'paint') return [(result as Uint8Array<ArrayBuffer>).buffer];
  if (type === 'line') return [(result as Float32Array<ArrayBuffer>).buffer];
  const picture = type === 'picture' ? (result as PictureData | null) : null;
  return picture?.kind === 'frames' ? picture.frames.map((f) => f.rgba.buffer) : [];
}

/** The hook may ask for room photos and the user's files, so only Cloak's own script can connect it. */
let connected = false;
function serve(port: MessagePort): void {
  port.onmessage = async ({ data }: MessageEvent<MlRequest>) => {
    let res: MlResponse;
    try {
      res = { id: data.id, ok: true, result: await handle(data) };
    } catch (e) {
      res = { id: data.id, ok: false, error: String(e) };
    }
    port.postMessage(res, res.ok ? buffers(data.type, res.result) : []);
  };
}
window.addEventListener('message', (ev: MessageEvent<{ type?: unknown; secret?: unknown } | null>) => {
  const port = ev.ports[0];
  const hello = ev.data;
  if (connected || !port || hello?.type !== ML_CONNECT || ev.origin !== 'https://meet.google.com') return;
  void chrome.tabs.getCurrent().then((tab) => {
    if (tab?.id === undefined) return;
    const bridge = chrome.tabs.connect(tab.id, { name: ML_ALIVE, frameId: 0 });
    bridge.onMessage.addListener((yes: unknown) => {
      if (connected || yes !== true) return;
      connected = true;
      serve(port);
    });
    bridge.postMessage(hello.secret);
  });
});
