import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { levelled, MAX_LINE_S } from '../../src/audio/line';
import { renderSound } from '../../src/audio/sounds';
import { SnapDetector } from '../../src/triggers/snap';
import { addSnap, noise, RATE, rng } from '../snap-sample';

type Add = (out: Float32Array, at: number, r: () => number) => void;
const snap =
  (level: number): Add =>
  (out, at, r) =>
    addSnap(out, at, level, r);
/** Noise from 0.1 to `seconds`+0.1 s with a soft start, like "sss". */
const hiss =
  (seconds: number): Add =>
  (out, at, r) => {
    let last = 0;
    for (let i = 0; i < RATE * seconds; i++) {
      const n = noise(r);
      out[at + i] = (out[at + i] ?? 0) + 0.15 * (n - last) * Math.min(1, i / 500);
      last = n;
    }
  };
const typing: Add = (out, at, r) => {
  for (let k = 0; k < 12; k++) snap(0.08)(out, at + Math.floor(k * 0.13 * RATE), r);
};
/** "Ta": a burst followed by a vowel. */
const syllable: Add = (out, at, r) => {
  snap(0.2)(out, at, r);
  for (let i = 0; i < RATE * 0.25; i++)
    for (let h = 1; h < 12; h++)
      out[at + 1500 + i] =
        (out[at + 1500 + i] ?? 0) +
        (0.12 / h) * Math.sin((2 * Math.PI * 140 * h * i) / RATE) * Math.min(1, i / 800);
};

/** Times (s) at which snaps are reported, in 3 s of audio with room noise. */
function detect(add: Add[], background = 0.002): number[] {
  const r = rng(7);
  const out = new Float32Array(RATE * 3).map(() => noise(r) * background);
  add.forEach((a) => a(out, RATE * 1, r));
  return scan(out, RATE);
}
function scan(samples: Float32Array, rate: number): number[] {
  const d = new SnapDetector(rate);
  const hits: number[] = [];
  for (let i = 0; i < samples.length; i += 480) if (d.push(samples.subarray(i, i + 480))) hits.push(i / rate);
  return hits;
}

describe('snap detector', () => {
  it.each([
    ['loud', 0.8, 0.002],
    ['soft', 0.12, 0.002],
    ['in a noisy room', 0.5, 0.02],
  ])('hears a %s snap once, within 0.3 s', (_, level, background) => {
    const hits = detect([snap(level)], background);
    expect(hits).toHaveLength(1);
    expect((hits[0] ?? 0) - 1).toBeLessThan(0.3);
  });
  it('hears every one of 40 snaps, wherever they fall in an analysis block', () => {
    const r = rng(5);
    const out = new Float32Array(RATE * 82).map(() => noise(r) * 0.003);
    for (let k = 0; k < 40; k++)
      addSnap(out, RATE * (1 + 2 * k) + Math.floor(r() * 2000), 0.05 + r() * 0.6, r);
    expect(scan(out, RATE)).toHaveLength(40);
  });
  it('hears two snaps a second apart', () => {
    const second: Add = (out, at, r) => snap(0.5)(out, at + RATE * 1.2, r);
    expect(detect([snap(0.5), second])).toHaveLength(2);
  });
  it.each([
    ['hiss', hiss(0.6)],
    ['short hiss', hiss(0.12)],
  ])('ignores %s', (_, sound) => expect(detect([sound])).toEqual([]));
  // These pass the filter once at most; the classifier turns them down.
  it.each([
    ['typing', typing],
    ['a syllable', syllable],
  ])('rarely asks about %s', (_, sound) => expect(detect([sound]).length).toBeLessThanOrEqual(1));

  it.skipIf(!existsSync('tests/fixtures/speech.wav')).each(['speech.wav', 'vanish.wav'])(
    'ignores %s',
    (f) => {
      const file = readFileSync(`tests/fixtures/${f}`);
      const pcm = new Int16Array(
        file.buffer.slice(file.byteOffset + 44, file.byteOffset + (file.length & ~1)),
      );
      const channels = file.readUInt16LE(22);
      const mono = Float32Array.from(
        { length: Math.floor(pcm.length / channels) },
        (_, i) => (pcm[i * channels] ?? 0) / 32768,
      );
      expect(scan(mono, file.readUInt32LE(24))).toEqual([]);
    },
  );
});

describe('sounds', () => {
  it.each(['fade', 'shimmer', 'dust', 'sparkle', 'glitch', 'teleport'] as const)(
    '%s is audible, not clipped',
    (name) => {
      for (const vanishing of [true, false]) {
        const s = renderSound(name, RATE, vanishing, rng(3));
        const peak = s.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
        expect(peak).toBeGreaterThan(0.3);
        expect(peak).toBeLessThanOrEqual(0.81);
        expect(s.every(Number.isFinite)).toBe(true);
        expect(Math.abs(s[0] ?? 1)).toBeLessThan(0.01);
        expect(Math.abs(s.at(-1) ?? 1)).toBeLessThan(0.01);
      }
    },
  );
});

describe('the line for a snap', () => {
  const tone = (seconds: number, level: number, quiet = 0): Float32Array =>
    Float32Array.from({ length: RATE * (seconds + 2 * quiet) }, (_, i) =>
      i < quiet * RATE || i > (seconds + quiet) * RATE ? 0 : level * Math.sin(i * 0.05),
    );
  const peak = (s: Float32Array): number => s.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  it('makes loud and quiet recordings equally loud, and never too loud', () => {
    const [loud, quiet] = [levelled(tone(1, 1), RATE), levelled(tone(1, 0.02), RATE)];
    expect(peak(loud)).toBeCloseTo(peak(quiet), 2);
    expect(peak(loud)).toBeLessThan(0.2);
    // A single bang in a quiet recording.
    const bang = tone(1, 0.01);
    bang[20_000] = 1;
    expect(peak(levelled(bang, RATE))).toBeLessThanOrEqual(0.5);
  });
  it('cuts silence and what is too long, and rejects silence', () => {
    expect(levelled(tone(1, 0.5, 2), RATE).length / RATE).toBeCloseTo(1.06, 1);
    expect(levelled(tone(20, 0.5), RATE).length / RATE).toBeCloseTo(MAX_LINE_S, 1);
    expect(levelled(new Float32Array(RATE), RATE)).toHaveLength(0);
  });
});
