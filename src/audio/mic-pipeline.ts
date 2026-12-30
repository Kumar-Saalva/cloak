import { renderRoom } from '../effects/air-strings/sound';
import { proxyTrack, type TrackIdentity } from '../pipeline/track-proxy';
import { renderSound, type SoundName } from './sounds';
import { switchedOn, trackGroup } from './track-group';
import { blend, buildVoice, type VoiceChain, type VoiceName, type VoiceParams } from './voices';

/** How soft the soundboard gets while the user speaks. */
const DUCKED = 0.3;
const DUCK_EVERY_MS = 60;
const SPEAKING = 0.3;
/** How long the user speaks to hear a voice before others do. */
export const TRIAL_MS = 4000;
/** Time constant for switching voices: quick, but without a click. */
const SWITCH_S = 0.012;

const rendered = new Map<string, Float32Array<ArrayBuffer>>();
/** Making a sound takes some milliseconds, so each is made once. */
function soundOf(name: SoundName, rate: number, forward: boolean): Float32Array<ArrayBuffer> {
  const key = `${name} ${rate} ${forward}`;
  let samples = rendered.get(key);
  if (!samples) rendered.set(key, (samples = renderSound(name, rate, forward)));
  return samples;
}

let shared: AudioContext | null = null;
function context(): AudioContext {
  if (!shared) {
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    shared = ctx;
    // Chrome may hold audio back until the first click or key press on the page.
    const resume = (): void => void ctx.resume().catch(() => undefined);
    for (const type of ['pointerdown', 'keydown']) window.addEventListener(type, resume, true);
    ctx.addEventListener('statechange', () => {
      if (ctx.state === 'suspended') resume();
    });
    resume();
  }
  return shared;
}

/**
 * real mic -> gate -> own voice -> out. A changed voice runs beside the own one, and only while it is chosen.
 * Sound effects join after all of that.
 */
export class MicPipeline {
  readonly track: MediaStreamTrack;
  private readonly ctx = context();
  private readonly source: MediaStreamAudioSourceNode;
  private readonly gate: GainNode;
  private readonly own: GainNode;
  private readonly board: GainNode;
  private readonly out: MediaStreamAudioDestinationNode;

  constructor(
    readonly real: MediaStreamTrack,
    requested: MediaTrackConstraints | undefined,
    identity: TrackIdentity | null,
    onEnded: (p: MicPipeline) => void,
  ) {
    const { ctx } = this;
    const source = (this.source = ctx.createMediaStreamSource(new MediaStream([real])));
    this.gate = ctx.createGain();
    this.out = ctx.createMediaStreamDestination();
    this.out.channelCount = real.getSettings().channelCount ?? 1;
    this.own = ctx.createGain();
    this.board = ctx.createGain();
    source.connect(this.gate).connect(this.own).connect(this.out);
    this.board.connect(this.out);
    const track = this.out.stream.getAudioTracks()[0];
    if (!track) throw new Error('no audio output track');
    this.track = track;
    proxyTrack(track, real, requested, identity);
    trackGroup(track, () => {
      real.stop();
      source.disconnect();
      this.gate.disconnect();
      this.own.disconnect();
      this.changed?.chain.close();
      this.changed = null;
      this.wanted++;
      this.stopTrial();
      this.stopSounds();
      this.stopNotes();
      this.music?.end.disconnect();
      this.music?.toUser.disconnect();
      onEnded(this);
    });
    // Unplugged: stop() alone fires no event, and Meet waits for one.
    real.addEventListener('ended', () => {
      track.stop();
      track.dispatchEvent(new Event('ended'));
    });
  }

  get rate(): number {
    return this.ctx.sampleRate;
  }

  get running(): boolean {
    return this.ctx.state === 'running';
  }

  private muted = false;
  setMuted(muted: boolean): void {
    this.muted = muted;
    this.setGate();
  }

  private setGate(): void {
    // 8 ms time constant: silent within a syllable, but without a click.
    this.gate.gain.setTargetAtTime(this.muted || this.trial ? 0 : 1, this.ctx.currentTime, 0.008);
  }

  /** Whether the page lets the sound through; Meet's mute button may switch the track off. */
  get switchedOn(): 'all' | 'some' | 'none' {
    return switchedOn(this.track);
  }

  // --- Voice changer ---------------------------------------------------------------------------

  private changed: { chain: VoiceChain; wet: GainNode } | null = null;
  /** Bumped by every change, so that a voice that was slow to load cannot come back. */
  private wanted = 0;

  /** The own voice goes on until the new one is ready. Rejects if that cannot be made, and changes nothing then. */
  async setVoice(name: VoiceName | null, params: VoiceParams | null): Promise<void> {
    const { ctx } = this;
    const run = ++this.wanted;
    const next = name && params ? await buildVoice(ctx, name, params.amount) : null;
    if (run !== this.wanted) return next?.close();
    const before = this.changed;
    const [dry, wet] = next && params ? blend(params.mix) : [1, 0];
    this.own.gain.setTargetAtTime(dry, ctx.currentTime, SWITCH_S);
    this.changed = null;
    if (next) {
      const gain = new GainNode(ctx, { gain: 0 });
      this.gate.connect(next.input);
      next.output.connect(gain).connect(this.out);
      gain.gain.setTargetAtTime(wet, ctx.currentTime, SWITCH_S);
      this.changed = { chain: next, wet: gain };
    }
    if (!before) return;
    before.wet.gain.setTargetAtTime(0, ctx.currentTime, SWITCH_S);
    setTimeout(() => {
      // Closed with the microphone in the meantime, it has no connection left to cut.
      try {
        this.gate.disconnect(before.chain.input);
      } catch {
        // Nothing to do.
      }
      before.chain.close();
      before.wet.disconnect();
    }, SWITCH_S * 8000);
  }

  /** Ends the voice trial that is going on; null when there is none. */
  private trial: AbortController | null = null;

  get onTrial(): boolean {
    return this.trial !== null;
  }

  stopTrial(): void {
    this.trial?.abort();
  }

  /**
   * Lets the user hear a voice before others do: takes a few seconds of the microphone with that voice, and
   * plays them to the user only. Others hear nothing meanwhile. The recording is never stored, and gone
   * afterwards. `onStep` tells what is going on.
   */
  async tryVoice(
    name: VoiceName,
    params: VoiceParams,
    onStep: (step: 'record' | 'play') => void,
  ): Promise<void> {
    const { ctx } = this;
    this.stopTrial();
    const trial = (this.trial = new AbortController());
    const { signal } = trial;
    const over = new Promise<void>((r) => signal.addEventListener('abort', () => r(), { once: true }));
    this.setGate();
    const cleanup: (() => void)[] = [];
    try {
      const chain = await buildVoice(ctx, name, params.amount);
      const [dry, wet] = blend(params.mix).map((gain) => new GainNode(ctx, { gain })) as [GainNode, GainNode];
      const to = ctx.createMediaStreamDestination();
      this.source.connect(dry).connect(to);
      this.source.connect(chain.input);
      chain.output.connect(wet).connect(to);
      cleanup.push(() => {
        // Closed with the microphone in the meantime, it has no connection left to cut.
        try {
          this.source.disconnect(dry);
          this.source.disconnect(chain.input);
        } catch {
          // Nothing to do.
        }
        chain.close();
      });
      if (signal.aborted) return;
      const parts: Blob[] = [];
      const recorder = new MediaRecorder(to.stream);
      recorder.ondataavailable = (e) => parts.push(e.data);
      const written = new Promise((r) => (recorder.onstop = r));
      recorder.start();
      onStep('record');
      await Promise.race([over, new Promise((r) => setTimeout(r, TRIAL_MS))]);
      recorder.stop();
      await written;
      if (signal.aborted) return;
      const buffer = await ctx.decodeAudioData(await new Blob(parts).arrayBuffer());
      const player = new AudioBufferSourceNode(ctx, { buffer });
      player.connect(ctx.destination);
      cleanup.push(() => player.disconnect());
      if (signal.aborted) return;
      const played = new Promise((r) => player.addEventListener('ended', r));
      player.start();
      onStep('play');
      await Promise.race([over, played]);
    } finally {
      for (const f of cleanup) f();
      if (this.trial === trial) {
        this.trial = null;
        this.setGate();
      }
    }
  }

  private meter: { node: AnalyserNode; samples: Float32Array<ArrayBuffer> } | null = null;

  /** How loud the user speaks now, 0..1. The avatar's lips follow it. */
  get level(): number {
    if (!this.meter) {
      const node = new AnalyserNode(this.ctx, { fftSize: 512 });
      // After the gate: when others hear nothing, the lips rest.
      this.gate.connect(node);
      this.meter = { node, samples: new Float32Array(node.fftSize) };
    }
    const { node, samples } = this.meter;
    node.getFloatTimeDomainData(samples);
    const loud = Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length);
    // Quiet speech is near 0.02 and loud speech near 0.2; below that is the noise of the room.
    return Math.min(1, Math.max(0, (Math.log10(loud + 1e-6) + 1.9) / 1.1));
  }

  private line: { node: AudioBufferSourceNode; gain: GainNode } | null = null;

  /** Says a line after `wait` seconds. A line that is still being said gives way to it. */
  say(samples: Float32Array<ArrayBuffer>, rate: number, volume: number, wait: number): void {
    const { ctx } = this;
    this.hush();
    const buffer = ctx.createBuffer(1, samples.length, rate);
    buffer.copyToChannel(samples, 0);
    const node = ctx.createBufferSource();
    const gain = ctx.createGain();
    node.buffer = buffer;
    gain.gain.value = volume;
    node.connect(gain).connect(this.out);
    const line = { node, gain };
    this.line = line;
    node.onended = () => {
      gain.disconnect();
      if (this.line === line) this.line = null;
    };
    node.start(ctx.currentTime + wait);
  }

  /** Cuts the line off: quickly, but not with a click. */
  hush(): void {
    const { line, ctx } = this;
    if (!line) return;
    this.line = null;
    line.gain.gain.setTargetAtTime(0, ctx.currentTime, 0.015);
    line.node.stop(ctx.currentTime + 0.09);
  }

  /** A sound that goes with something in the picture. `forward`: backwards for a return. */
  play(name: SoundName, forward: boolean, volume: number): void {
    const samples = soundOf(name, this.ctx.sampleRate, forward);
    this.start(samples, this.ctx.sampleRate, volume, this.out);
  }

  // --- Air Strings -----------------------------------------------------------------------------

  /** Made when the strings appear. Nothing of it touches the voice. */
  private music: { notes: GainNode; end: AudioNode; toUser: GainNode } | null = null;
  private readonly ringing = new Map<number, { node: AudioBufferSourceNode; gain: GainNode }[]>();

  /** Takes a moment, so it is done before the first note. */
  prepareNotes(): void {
    this.music ??= this.buildMusic();
  }

  /** A note of one string, in `wait` seconds. The string can only sound once: its last note gives way. */
  note(
    string: number,
    samples: Float32Array<ArrayBuffer>,
    wait: number,
    volume: number,
    hear: boolean,
  ): void {
    const { ctx } = this;
    const { notes, toUser } = (this.music ??= this.buildMusic());
    const at = ctx.currentTime + wait;
    notes.gain.setTargetAtTime(volume, ctx.currentTime, 0.02);
    toUser.gain.setTargetAtTime(hear ? 1 : 0, ctx.currentTime, 0.02);
    this.fadeNotes(string, at, 0.015);
    const played = this.start(samples, ctx.sampleRate, 1, notes, at);
    const list = this.ringing.get(string) ?? [];
    this.ringing.set(string, [...list, played]);
    played.node.addEventListener('ended', () => {
      const left = this.ringing.get(string)?.filter((p) => p !== played) ?? [];
      if (left.length) this.ringing.set(string, left);
      else this.ringing.delete(string);
    });
  }

  /** A short note that only the user hears. */
  whisper(samples: Float32Array<ArrayBuffer>, volume: number): void {
    this.start(samples, this.ctx.sampleRate, volume, this.ctx.destination);
  }

  /** Silences a string, as a hand on it would. */
  damp(string: number): void {
    this.fadeNotes(string, this.ctx.currentTime, 0.06);
  }

  stopNotes(): void {
    for (const string of this.ringing.keys()) this.damp(string);
  }

  private fadeNotes(string: number, at: number, seconds: number): void {
    for (const { node, gain } of this.ringing.get(string) ?? []) {
      gain.gain.setTargetAtTime(0, at, seconds / 3);
      node.stop(at + seconds * 2);
    }
  }

  /** notes -> with a little room -> limiter -> out, and to the user if they want to hear it. */
  private buildMusic(): { notes: GainNode; end: AudioNode; toUser: GainNode } {
    const { ctx } = this;
    const notes = new GainNode(ctx, { gain: 0 });
    const samples = renderRoom(ctx.sampleRate);
    const buffer = ctx.createBuffer(1, samples.length, ctx.sampleRate);
    buffer.copyToChannel(samples, 0);
    const room = new ConvolverNode(ctx, { buffer });
    const wet = new GainNode(ctx, { gain: 0.22 });
    // Many strings at once stay as loud as a few.
    const limit = new DynamicsCompressorNode(ctx, {
      threshold: -14,
      knee: 8,
      ratio: 10,
      attack: 0.002,
      release: 0.18,
    });
    // It lets the very first moment through and raises the rest, so what is left over is rounded off.
    const curve = new Float32Array(1025).map((_, i) => 0.9 * Math.tanh(((i - 512) / 512) * 1.1));
    const end = new WaveShaperNode(ctx, { curve });
    const toUser = new GainNode(ctx, { gain: 0 });
    notes.connect(limit);
    notes.connect(room).connect(wet).connect(limit);
    limit.connect(end).connect(this.out);
    end.connect(toUser).connect(ctx.destination);
    return { notes, end, toUser };
  }

  // --- Soundboard ------------------------------------------------------------------------------

  private readonly playing = new Map<string, { node: AudioBufferSourceNode; gain: GainNode }>();
  private ducking: ReturnType<typeof setInterval> | null = null;

  /**
   * One button of the soundboard. Pressed again, the sound begins again rather than sounding twice. `hear`:
   * the user hears it as well. `duck`: it gets softer while the user speaks.
   */
  press(id: string, sound: SoundName | Float32Array<ArrayBuffer>, rate: number, o: Press): void {
    const { ctx } = this;
    this.silence(id);
    const samples = typeof sound === 'string' ? soundOf(sound, ctx.sampleRate, true) : sound;
    const played = this.start(
      samples,
      typeof sound === 'string' ? ctx.sampleRate : rate,
      o.volume,
      this.board,
    );
    if (o.hear) played.gain.connect(ctx.destination);
    this.playing.set(id, played);
    played.node.addEventListener('ended', () => {
      if (this.playing.get(id) === played) this.playing.delete(id);
      if (!this.playing.size) this.stopDucking();
    });
    if (o.duck)
      this.ducking ??= setInterval(() => {
        this.board.gain.setTargetAtTime(this.level > SPEAKING ? DUCKED : 1, ctx.currentTime, 0.08);
      }, DUCK_EVERY_MS);
    else this.stopDucking();
  }

  stopSounds(): void {
    for (const id of [...this.playing.keys()]) this.silence(id);
    this.stopDucking();
  }

  private stopDucking(): void {
    if (this.ducking) clearInterval(this.ducking);
    this.ducking = null;
    this.board.gain.setTargetAtTime(1, this.ctx.currentTime, 0.05);
  }

  private silence(id: string): void {
    const played = this.playing.get(id);
    if (!played) return;
    this.playing.delete(id);
    played.gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.01);
    played.node.stop(this.ctx.currentTime + 0.06);
  }

  private start(
    samples: Float32Array<ArrayBuffer>,
    rate: number,
    volume: number,
    to: AudioNode,
    at = 0,
  ): { node: AudioBufferSourceNode; gain: GainNode } {
    const { ctx } = this;
    const buffer = ctx.createBuffer(1, samples.length, rate);
    buffer.copyToChannel(samples, 0);
    const node = new AudioBufferSourceNode(ctx, { buffer });
    const gain = new GainNode(ctx, { gain: volume });
    node.connect(gain).connect(to);
    node.addEventListener('ended', () => gain.disconnect());
    node.start(at);
    return { node, gain };
  }
}

export interface Press {
  volume: number;
  hear: boolean;
  duck: boolean;
}
