import { fitRoom, type Fitted } from '../../src/pipeline/align';
import { serve, type AlignJob } from '../../src/ml/worker-rpc';

// No model, but almost half a second of sums, which would hold up the video in the page.
serve<AlignJob, Fitted>(
  Promise.resolve(({ live, room }: AlignJob) => fitRoom(live, room)),
  (fitted) => (fitted && fitted !== 'same' ? [fitted.rgba.buffer] : []),
);
