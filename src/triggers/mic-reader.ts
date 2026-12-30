/** Pauses before a microphone is opened again. The last one repeats. */
const AGAIN_MS = [1000, 2000, 5000, 10_000];
/** After listening for this long, the next pause is a short one again. */
const LASTED_MS = 30_000;

type Listener = (samples: Float32Array, rate: number) => void;

/**
 * Reads a microphone for as long as it is wanted. One that ends, because it was unplugged or its driver
 * failed, is opened again.
 *
 * It uses MediaStreamTrackProcessor rather than an AudioWorklet, which would have to load a script into
 * Meet's page. The buffer rides out busy moments on the main thread.
 */
export class MicReader {
  /** Changes with every start and stop, so that an older loop ends. */
  private run = 0;
  private track: MediaStreamTrack | null = null;

  constructor(
    private readonly open: () => Promise<MediaStreamTrack>,
    /** Called for each microphone, since the next one may have another rate. */
    private readonly listener: () => Listener,
    private readonly onOpen: () => void,
    /** Said once, and again only after it had worked in between. */
    private readonly onProblem: (e: unknown) => void,
  ) {}

  start(): void {
    this.stop();
    void this.loop(this.run);
  }

  stop(): void {
    this.run++;
    this.track?.stop();
    this.track = null;
  }

  private async loop(run: number): Promise<void> {
    let told = false;
    for (let tries = 0; run === this.run; tries++) {
      let since = Infinity;
      try {
        const track = await this.open();
        if (run !== this.run) return track.stop();
        this.track = track;
        told = false;
        this.onOpen();
        since = performance.now();
        await this.read(track, this.listener());
      } catch (e) {
        if (run === this.run && !told) this.onProblem(e);
        told = true;
      }
      if (run !== this.run) return;
      this.track?.stop();
      if (performance.now() - since > LASTED_MS) tries = 0;
      await new Promise((r) => setTimeout(r, AGAIN_MS[Math.min(tries, AGAIN_MS.length - 1)]));
    }
  }

  /** Returns when the track ends. */
  private async read(track: MediaStreamTrack, listen: Listener): Promise<void> {
    const audio = track as MediaStreamAudioTrack;
    const reader = new MediaStreamTrackProcessor({ track: audio, maxBufferSize: 200 }).readable.getReader();
    let samples = new Float32Array();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      if (samples.length !== value.numberOfFrames) samples = new Float32Array(value.numberOfFrames);
      value.copyTo(samples, { planeIndex: 0, format: 'f32-planar' });
      const rate = value.sampleRate;
      value.close();
      listen(samples, rate);
    }
  }
}
