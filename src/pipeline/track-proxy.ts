export interface TrackIdentity {
  label: string;
  deviceId: string;
  groupId: string;
}

/**
 * Makes an output track answer questions as the real device would, so Meet sees a normal camera or
 * mic. With an identity (virtual device) it reports Cloak's ids instead of the hardware's.
 */
export function proxyTrack(
  out: MediaStreamTrack,
  real: MediaStreamTrack,
  requested: MediaTrackConstraints | undefined,
  identity: TrackIdentity | null,
  /** Meet's constraints replace those that Cloak had set. */
  onConstrained: () => void = () => undefined,
): void {
  let constraints = requested ?? {};
  const ids = identity && { deviceId: identity.deviceId, groupId: identity.groupId };
  Object.defineProperties(out, {
    label: { get: () => identity?.label ?? real.label, configurable: true },
    muted: { get: () => real.muted, configurable: true },
    getSettings: { value: () => ({ ...real.getSettings(), ...ids }), configurable: true },
    getCapabilities: { value: () => ({ ...real.getCapabilities(), ...ids }), configurable: true },
    getConstraints: { value: () => constraints, configurable: true },
    applyConstraints: {
      value: async (c?: MediaTrackConstraints) => {
        // The real track already is the right device, and would reject Cloak's made-up id.
        const rest = { ...c };
        delete rest.deviceId;
        delete rest.groupId;
        await real.applyConstraints(rest);
        constraints = c ?? {};
        onConstrained();
      },
      configurable: true,
    },
  });
  for (const type of ['mute', 'unmute'])
    real.addEventListener(type, () => out.dispatchEvent(new Event(type)));
}
