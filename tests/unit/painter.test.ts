import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { agreed, CANVAS, createPainter } from '../../src/ml/painter';

const file = (name: string): ArrayBuffer => new Uint8Array(readFileSync(`public/models/${name}`)).buffer;

describe.skipIf(!existsSync('public/models/wall.bin'))('the painter', () => {
  it('fills a gap in a wall with the colours around it', async () => {
    const run = await createPainter(file('wall.wasm'), file('wall.bin'));
    const colour = [0.5, 0.1, -0.3];
    const input = new Float32Array(CANVAS * CANVAS * 4);
    const inGap = (i: number): boolean =>
      Math.abs((i % CANVAS) - 256) < 70 && Math.abs(Math.floor(i / CANVAS) - 300) < 90;
    for (let i = 0; i < CANVAS * CANVAS; i++) input.set(inGap(i) ? [-0.5, 0, 0, 0] : [0.5, ...colour], i * 4);
    const made = run(input);
    let [most, sum, n] = [0, 0, 0];
    for (let i = 0; i < CANVAS * CANVAS; i++) {
      if (!inGap(i)) continue;
      for (let c = 0; c < 3; c++) {
        const off = Math.abs(made[i * 8 + c]! - colour[c]!);
        most = Math.max(most, off);
        sum += off;
        n++;
      }
    }
    expect(sum / n).toBeLessThan(0.05);
    expect(most).toBeLessThan(0.4);
  }, 30_000);

  it('refuses weights of another size', async () => {
    const short = file('wall.bin').slice(0, -4);
    await expect(createPainter(file('wall.wasm'), short)).rejects.toThrow();
  });
});

describe('several paintings of one gap', () => {
  const painting = (shade: (x: number, y: number) => number): Uint8Array => {
    const out = new Uint8Array(CANVAS * CANVAS * 4);
    for (let i = 0; i < CANVAS * CANVAS; i++)
      out.fill(shade(i % CANVAS, Math.floor(i / CANVAS)), i * 4, i * 4 + 3);
    return out;
  };
  const at = (rgba: Uint8Array, x: number, y: number): number[] => [
    ...rgba.subarray((y * CANVAS + x) * 4, (y * CANVAS + x) * 4 + 4),
  ];

  it('leaves out what only one of them has', () => {
    const wall = [100, 102, 98, 101, 99].map((v) => painting(() => v));
    const odd = painting((x, y) => (x > 200 && x < 260 && y > 300 && y < 360 ? 160 : 100));
    const out = agreed([...wall, odd]);
    expect(at(out, 230, 330)[0]).toBeCloseTo(100, -1);
    expect(at(out, 230, 330)[3]).toBeGreaterThan(150);
    expect(at(out, 20, 20)[3]).toBe(255);
  });

  it('is not used where they disagree, and changes slowly from there', () => {
    const out = agreed([20, 60, 100, 140, 180, 220].map((v) => painting((x) => (x < 256 ? 100 : v))));
    expect(at(out, 100, 256)).toEqual([100, 100, 100, 255]);
    expect(at(out, 400, 256)[3]).toBe(0);
    const row = Array.from({ length: CANVAS }, (_, x) => at(out, x, 256)[3]!);
    const step = row.slice(1).reduce((most, v, i) => Math.max(most, Math.abs(v - row[i]!)), 0);
    expect(step).toBeLessThan(40);
  });
});
