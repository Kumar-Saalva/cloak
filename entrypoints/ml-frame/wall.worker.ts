import { createPainter, paint } from '../../src/ml/painter';
import { serve, type PaintJob } from '../../src/ml/worker-rpc';

const bytes = async (name: string): Promise<ArrayBuffer> => (await fetch(`/models/${name}`)).arrayBuffer();

serve<PaintJob, Uint8Array<ArrayBuffer>>(
  Promise.all([bytes('wall.wasm'), bytes('wall.bin')])
    .then(([wasm, weights]) => createPainter(wasm, weights))
    .then(
      (run) =>
        ({ room }) =>
          paint(run, room),
    ),
  (picture) => [picture.buffer],
);
