/**
 * Web Audio cannot tell when a page has stopped every copy of a track, so Cloak counts them. Tracks
 * outside a group behave exactly as before.
 */
interface Group {
  live: Set<MediaStreamTrack>;
  onAllStopped: () => void;
}
const groups = new WeakMap<MediaStreamTrack, Group>();

export function trackGroup(track: MediaStreamTrack, onAllStopped: () => void): void {
  groups.set(track, { live: new Set([track]), onAllStopped });
}

/** Whether this is a track made by Cloak, or a copy of one. */
export const inTrackGroup = (track: MediaStreamTrack): boolean => groups.has(track);

/** Whether the page lets sound or pictures through its copies: all of them, some, or none. */
export function switchedOn(track: MediaStreamTrack): 'all' | 'some' | 'none' {
  const live = [...(groups.get(track)?.live ?? [track])];
  if (live.every((t) => t.enabled)) return 'all';
  return live.some((t) => t.enabled) ? 'some' : 'none';
}

function join(from: MediaStreamTrack | undefined, copy: MediaStreamTrack | undefined): void {
  const g = from && groups.get(from);
  if (!g || !copy || copy.readyState === 'ended') return;
  groups.set(copy, g);
  g.live.add(copy);
}

/** Wraps methods in Proxies, which keep `toString()`, `name` and `length` native-looking. */
export function installTrackGroups(): void {
  const track = MediaStreamTrack.prototype;
  const stream = MediaStream.prototype;
  track.clone = new Proxy(track.clone, {
    apply(target, self: MediaStreamTrack) {
      const copy = Reflect.apply(target, self, []);
      join(self, copy);
      return copy;
    },
  });
  track.stop = new Proxy(track.stop, {
    apply(target, self: MediaStreamTrack) {
      Reflect.apply(target, self, []);
      const g = groups.get(self);
      if (!g) return;
      groups.delete(self);
      g.live.delete(self);
      if (g.live.size === 0) g.onAllStopped();
    },
  });
  stream.clone = new Proxy(stream.clone, {
    apply(target, self: MediaStream) {
      const copy = Reflect.apply(target, self, []);
      // MediaStream.clone() keeps the order of tracks within each kind.
      self.getAudioTracks().forEach((t, i) => join(t, copy.getAudioTracks()[i]));
      self.getVideoTracks().forEach((t, i) => join(t, copy.getVideoTracks()[i]));
      return copy;
    },
  });
}
