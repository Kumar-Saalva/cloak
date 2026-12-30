import { PITCH, pitchSource } from './pitch';

export type VoiceName = 'chipmunk' | 'deep' | 'robot' | 'echo' | 'hall' | 'radio';
export interface VoiceParams {
  /** 0 = only the user's own voice, 1 = only the changed one. In the middle both are at full strength. */
  mix: number;
  amount: number;
}
interface VoiceInfo {
  name: string;
  voice: readonly string[];
  mix: number;
  amount: { label: string; min: number; max: number; step: number; default: number };
}

export const VOICES: Record<VoiceName, VoiceInfo> = {
  chipmunk: {
    name: 'Chipmunk',
    voice: ['chipmunk', 'chipmunk voice', 'high voice', 'voice chipmunk'],
    mix: 1,
    amount: { label: 'Higher by (half tones)', min: 2, max: 12, step: 1, default: 7 },
  },
  deep: {
    name: 'Deep',
    voice: ['deep voice', 'voice deep', 'low voice', 'deep'],
    mix: 1,
    amount: { label: 'Lower by (half tones)', min: 2, max: 10, step: 1, default: 5 },
  },
  robot: {
    name: 'Robot',
    voice: ['robot voice', 'voice robot', 'robot'],
    mix: 1,
    amount: { label: 'Hum (Hz)', min: 30, max: 120, step: 5, default: 55 },
  },
  echo: {
    name: 'Echo',
    voice: ['echo voice', 'voice echo'],
    mix: 0.35,
    amount: { label: 'Repeats after (s)', min: 0.1, max: 0.8, step: 0.05, default: 0.3 },
  },
  hall: {
    name: 'Big hall',
    voice: ['hall voice', 'voice hall', 'big hall', 'reverb'],
    mix: 0.35,
    amount: { label: 'Rings for (s)', min: 0.5, max: 5, step: 0.5, default: 2 },
  },
  radio: {
    name: 'Walkie-talkie',
    voice: ['radio voice', 'voice radio', 'walkie talkie'],
    mix: 1,
    amount: { label: 'Crackle', min: 0, max: 1, step: 0.1, default: 0.4 },
  },
};
export const isVoice = (name: string): name is VoiceName => Object.hasOwn(VOICES, name);

/** How much of a change of voice the throat goes along with. With 1 it sounds like a tape at the wrong speed. */
export const THROAT = 0.4;

/** Settings hold only what the user changed. */
export function voiceParams(name: VoiceName, saved: Partial<VoiceParams> = {}): VoiceParams {
  const { mix, amount } = VOICES[name];
  const fit = (v: unknown, low: number, high: number, other: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(high, Math.max(low, v)) : other;
  return {
    mix: fit(saved.mix, 0, 1, mix),
    amount: fit(saved.amount, amount.min, amount.max, amount.default),
  };
}

/** Loudness of the own and of the changed voice. */
export const blend = (mix: number): [dry: number, wet: number] => [
  Math.min(1, 2 - 2 * mix),
  Math.min(1, 2 * mix),
];

export interface VoiceChain {
  input: AudioNode;
  output: AudioNode;
  close(): void;
}

let worklet: Promise<void> | null = null;
function loadWorklet(ctx: AudioContext): Promise<void> {
  if (!worklet) {
    const url = URL.createObjectURL(new Blob([pitchSource()], { type: 'text/javascript' }));
    worklet = ctx.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
    // Another try may work.
    worklet.catch(() => (worklet = null));
  }
  return worklet;
}

/** The echo of a large room: noise that dies away, darker towards the end. */
export function hallSound(
  rate: number,
  seconds: number,
  random: () => number = Math.random,
): Float32Array<ArrayBuffer> {
  const out = new Float32Array(Math.round(rate * seconds));
  let low = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / out.length;
    low += (random() * 2 - 1 - low) * (0.6 - 0.5 * t);
    // -60 dB at the end, which is what "rings for" means.
    out[i] = low * 10 ** (-3 * t) * Math.min(1, i / (rate * 0.01));
  }
  return out;
}

/** Everything from the user's voice to the changed one. */
export async function buildVoice(ctx: AudioContext, name: VoiceName, amount: number): Promise<VoiceChain> {
  const input = new GainNode(ctx);
  const output = new GainNode(ctx);
  let stop = (): void => undefined;
  switch (name) {
    case 'chipmunk':
    case 'deep': {
      await loadWorklet(ctx);
      const ratio = 2 ** ((name === 'deep' ? -amount : amount) / 12);
      const node = new AudioWorkletNode(ctx, PITCH, { parameterData: { ratio, throat: ratio ** THROAT } });
      input.connect(node).connect(output);
      stop = () => node.port.postMessage('stop');
      break;
    }
    case 'robot': {
      // Multiplied by a hum, the melody of the voice is gone; the short echo gives it a metal body.
      const ring = new GainNode(ctx, { gain: 0 });
      const hum = new OscillatorNode(ctx, { type: 'sawtooth', frequency: amount });
      const depth = new GainNode(ctx, { gain: 1.4 });
      const comb = new DelayNode(ctx, { delayTime: 0.009 });
      const again = new GainNode(ctx, { gain: 0.55 });
      const tone = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 5000 });
      hum.connect(depth).connect(ring.gain);
      input.connect(ring).connect(tone).connect(output);
      ring.connect(comb).connect(again).connect(comb);
      comb.connect(tone);
      hum.start();
      stop = () => hum.stop();
      break;
    }
    case 'echo': {
      const delay = new DelayNode(ctx, { maxDelayTime: 1, delayTime: amount });
      const again = new GainNode(ctx, { gain: 0.45 });
      const softer = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 3500 });
      input.connect(delay).connect(softer).connect(output);
      softer.connect(again).connect(delay);
      break;
    }
    case 'hall': {
      const sound = hallSound(ctx.sampleRate, amount);
      const buffer = ctx.createBuffer(1, sound.length, ctx.sampleRate);
      buffer.copyToChannel(sound, 0);
      input
        .connect(new ConvolverNode(ctx, { buffer }))
        .connect(new GainNode(ctx, { gain: 2 }))
        .connect(output);
      break;
    }
    case 'radio': {
      const curve = Float32Array.from({ length: 1025 }, (_, i) => {
        const x = i / 512 - 1;
        const k = 1 + amount * 24;
        return Math.tanh(k * x) / Math.tanh(k);
      });
      input
        .connect(new BiquadFilterNode(ctx, { type: 'highpass', frequency: 450, Q: 0.9 }))
        .connect(new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 2700, Q: 0.9 }))
        .connect(new WaveShaperNode(ctx, { curve, oversample: '2x' }))
        // Distortion makes a voice much louder.
        .connect(new GainNode(ctx, { gain: 1 / (1 + amount * 3) }))
        .connect(output);
      break;
    }
  }
  return {
    input,
    output,
    close: () => {
      stop();
      input.disconnect();
      output.disconnect();
    },
  };
}
