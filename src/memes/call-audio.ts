/**
 * The sound of the others in the call, mixed into one track for Chrome's on-device recogniser. It is
 * recognised on this computer, matched against the meme phrases and dropped: nothing is recorded, stored
 * or sent.
 */
export class CallAudio {
  private readonly tracks = new Set<MediaStreamTrack>();
  private ctx: AudioContext | null = null;
  private mix: MediaStreamAudioDestinationNode | null = null;
  private readonly sources = new Map<MediaStreamTrack, MediaStreamAudioSourceNode>();

  /** Notes incoming audio tracks. The connection itself is not touched. */
  install(): void {
    const Real = window.RTCPeerConnection as typeof RTCPeerConnection | undefined;
    if (!Real) return;
    const note = ({ track }: RTCTrackEvent): void => {
      if (track.kind !== 'audio') return;
      this.tracks.add(track);
      this.join(track);
      track.addEventListener('ended', () => {
        this.tracks.delete(track);
        this.leave(track);
      });
    };
    window.RTCPeerConnection = new Proxy(Real, {
      construct(target, args: [RTCConfiguration?], self) {
        const pc = Reflect.construct(target, args, self as () => void) as RTCPeerConnection;
        try {
          pc.addEventListener('track', note);
        } catch {
          // Then others cannot trigger memes by voice.
        }
        return pc;
      },
    });
  }

  get available(): boolean {
    return [...this.tracks].some((t) => t.readyState === 'live');
  }

  /** A track with everybody's voice. Stop it to stop listening. */
  open(): MediaStreamTrack {
    this.ctx ??= new AudioContext();
    void this.ctx.resume().catch(() => undefined);
    this.mix = this.ctx.createMediaStreamDestination();
    for (const t of this.tracks) this.join(t);
    const [track] = this.mix.stream.getAudioTracks();
    if (!track) throw new Error('no call audio');
    return track;
  }

  close(): void {
    for (const t of [...this.sources.keys()]) this.leave(t);
    this.mix?.stream.getTracks().forEach((t) => t.stop());
    this.mix = null;
  }

  private join(track: MediaStreamTrack): void {
    if (!this.ctx || !this.mix || this.sources.has(track) || track.readyState !== 'live') return;
    const source = this.ctx.createMediaStreamSource(new MediaStream([track]));
    source.connect(this.mix);
    this.sources.set(track, source);
  }

  private leave(track: MediaStreamTrack): void {
    this.sources.get(track)?.disconnect();
    this.sources.delete(track);
  }
}
