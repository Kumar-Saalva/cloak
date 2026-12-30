import type { CameraMode } from '../shared/types';

/** 64 hex characters like Chrome's own ids, in case Meet validates or stores them. */
export const CLOAK_CAMERA_ID = 'c10a'.repeat(16);
export const CLOAK_MIC_ID = 'c10b'.repeat(16);
export const CLOAK_GROUP_ID = 'c10c'.repeat(16);

function deviceIds(c: MediaTrackConstraints | boolean | undefined): string[] {
  if (typeof c !== 'object') return [];
  const sets = [c, ...(c.advanced ?? [])];
  return sets.flatMap(({ deviceId }) => {
    const v =
      typeof deviceId === 'object' && !Array.isArray(deviceId)
        ? (deviceId.exact ?? deviceId.ideal)
        : deviceId;
    return v === undefined ? [] : Array.isArray(v) ? v : [v];
  });
}

/** Swaps the virtual device id for the chosen real one, or drops it to mean "any". */
export function toRealDevice(c: MediaTrackConstraints, realId: string | null): MediaTrackConstraints {
  const { deviceId: _virtual, groupId: _group, ...rest } = c;
  // Meet may repeat the id under `advanced`, where the fake one could never match.
  const advanced = rest.advanced?.map(({ deviceId: _d, groupId: _g, ...a }) => a);
  return {
    ...rest,
    ...(advanced ? { advanced } : {}),
    ...(realId ? { deviceId: { exact: realId } } : {}),
  };
}

export interface Resolved {
  /** What to ask the browser for. */
  constraints: MediaTrackConstraints | boolean | undefined;
  process: boolean;
  /** True when Meet asked for the Cloak device, so the track must keep reporting that id. */
  virtual: boolean;
}

export function resolveRequest(
  c: MediaTrackConstraints | boolean | undefined,
  mode: CameraMode,
  virtualId: string,
  realId: string | null,
): Resolved {
  if (!c) return { constraints: c, process: false, virtual: false };
  if (typeof c === 'object' && deviceIds(c).includes(virtualId))
    return { constraints: toRealDevice(c, realId), process: true, virtual: true };
  return { constraints: c, process: mode === 'transparent', virtual: false };
}
