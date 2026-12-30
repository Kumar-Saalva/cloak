import { createPartSegmenter } from '../../src/ml/segmenter';
import { serve, type ImageJob } from '../../src/ml/worker-rpc';
import type { ClassMask } from '../../src/shared/ml-protocol';

serve<ImageJob, ClassMask>(
  createPartSegmenter().then(
    (find) =>
      ({ image, timestamp }: ImageJob) =>
        find(image, timestamp),
  ),
);
