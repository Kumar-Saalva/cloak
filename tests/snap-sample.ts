export const RATE = 48_000;

/** Repeatable noise, 0..1. */
export function rng(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 48271) % 2147483647) / 2147483647;
}
export const noise = (r: () => number): number => r() * 2 - 1;

/** Adds a finger snap: a click, then a palm resonance that dies within ~50 ms, plus a little room echo. */
export function addSnap(out: Float32Array, at: number, level: number, r: () => number): void {
  for (let i = 0; i < RATE * 0.25; i++) {
    const t = i / RATE;
    const ring =
      Math.sin(2 * Math.PI * 2600 * t) * 0.6 + Math.sin(2 * Math.PI * 1700 * t) * 0.3 + noise(r) * 0.5;
    out[at + i] = (out[at + i] ?? 0) + level * ring * (Math.exp(-t / 0.009) + 0.04 * Math.exp(-t / 0.06));
  }
}

/** 16-bit mono WAV file. */
export function wav(samples: Float32Array): Buffer {
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + samples.length * 2, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(RATE, 24);
  b.writeUInt32LE(RATE * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((v, i) => b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), 44 + i * 2));
  return b;
}
