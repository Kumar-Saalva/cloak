import { describe, expect, it } from 'vitest';
import { iSaid } from '../../src/triggers/i-said';
import { afterSaid, LoneWords } from '../../src/triggers/lone-words';

const RATE = 16_000;
const BLOCK = 160;
/** Room noise with voices in it, from and to in seconds. A voice is a tone of 200 Hz here. */
function hear(seconds: number, voices: [number, number][]): { out: Float32Array; short: boolean[] } {
  const lone = new LoneWords(RATE);
  const out = new Float32Array(seconds * RATE);
  const short: boolean[] = [];
  for (let at = 0; at + BLOCK <= out.length; at += BLOCK) {
    const block = Float32Array.from({ length: BLOCK }, (_, i) => {
      const t = (at + i) / RATE;
      const on = voices.some(([a, b]) => t >= a && t < b);
      return (Math.random() - 0.5) * 0.002 + (on ? 0.05 * Math.sin(2 * Math.PI * 200 * t) : 0);
    });
    out.set(lone.push(block), at);
    short.push(lone.short);
  }
  return { out, short };
}
const level = (x: Float32Array, from: number, to: number): number =>
  Math.sqrt(x.slice(from * RATE, to * RATE).reduce((s, v) => s + v * v, 0) / ((to - from) * RATE));
const SAID_S = iSaid(RATE).length / RATE;

describe('words on their own', () => {
  it('come after "I said", all of them, as loud as that, and then there is silence', () => {
    const { out, short } = hear(4, [[1, 1.4]]);
    expect(level(out, 0, 0.99)).toBe(0);
    expect(level(out, 1, 1 + SAID_S)).toBeGreaterThan(0.03);
    const word = 1 + SAID_S + 0.18;
    expect(level(out, word + 0.02, word + 0.38)).toBeGreaterThan(0.15);
    expect(level(out, word + 0.6, 4)).toBe(0);
    expect(short.at(-1)).toBe(true);
    // Known before the word can have been recognised.
    expect(short[Math.round((word + 0.2) * 100)]).toBe(true);
  });
  it('are told from sentences', () => {
    const { out, short } = hear(6, [[1, 4]]);
    expect(short.some(Boolean)).toBe(false);
    expect(level(out, 3.5, 6)).toBe(0);
  });
  it('are heard one after the other', () => {
    const { out, short } = hear(7, [
      [1, 1.3],
      [3, 3.5],
    ]);
    expect(level(out, 3, 3 + SAID_S)).toBeGreaterThan(0.03);
    expect(short[320]).toBe(false);
    expect(short.at(-1)).toBe(true);
  });
  it('are what follows "I said"', () => {
    expect(afterSaid(' I said madagascar')).toBe('madagascar');
    expect(afterSaid('I said, hey bro')).toBe('hey bro');
    for (const t of ['I said', 'I', 'hello there', 'I sat down'.slice(0, 5)]) expect(afterSaid(t)).toBeNull();
  });
  it('has the recorded words at the rate of any microphone', () => {
    for (const rate of [16_000, 44_100, 48_000]) {
      const x = iSaid(rate);
      expect(x.length / rate).toBeCloseTo(0.557, 2);
      expect(Math.max(...x.map(Math.abs))).toBeCloseTo(0.3, 1);
    }
  });
});
