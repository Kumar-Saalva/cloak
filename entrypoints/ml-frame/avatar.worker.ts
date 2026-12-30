import { createPuppets } from '../../src/ml/puppet';
import { serve } from '../../src/ml/worker-rpc';
import type { AvatarPicture } from '../../src/shared/ml-protocol';

serve(new Promise<ReturnType<typeof createPuppets>>((r) => r(createPuppets())), (p: AvatarPicture) => [
  p.rgba.buffer,
]);
