import { createSnapClassifier, snapScore } from '../../src/ml/snap-classifier';
import { learn, usable } from '../../src/ml/snap-teacher';
import { serve, type SnapJob } from '../../src/ml/worker-rpc';
import type { SnapAnswer } from '../../src/shared/ml-protocol';

serve<SnapJob, SnapAnswer>(
  createSnapClassifier().then((listen) => (job: SnapJob): SnapAnswer => {
    if ('snaps' in job) return learn(job.snaps, job.noises, job.at);
    const heard = listen(job.samples, job.rate);
    return { ...heard, score: snapScore(heard, usable(job.taught) ? job.taught : null) };
  }),
);
