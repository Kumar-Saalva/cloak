import { expect, it, vi } from 'vitest';
import { deleteImage } from '../../src/shared/library';
import { retire, writeSettings } from '../../src/state/settings';

vi.mock('../../src/shared/library', () => ({ deleteImage: vi.fn() }));

it('an update forgets the wake word, its model and Google recognition, and keeps the rest', async () => {
  let stored: Record<string, unknown> = {
    settings: { wakeEnabled: true, wakeModelId: 'mine', voiceAllowCloud: true, fadeMs: 900 },
  };
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: () => Promise.resolve(stored),
        set: (v: Record<string, unknown>) => {
          stored = v;
          return Promise.resolve();
        },
      },
    },
  });
  await Promise.all([writeSettings({ onboarded: true }), retire()]);
  expect(stored).toEqual({ settings: { fadeMs: 900, onboarded: true } });
  expect(deleteImage).toHaveBeenCalledExactlyOnceWith('mine');
});
