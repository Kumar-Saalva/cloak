import { describe, expect, it } from 'vitest';
import { layoutHead, placeOn } from '../../src/effects/pixel-remix';
import { headOf, type Body } from '../../src/effects/pixel-remix/body';
import { chosen, choosing, pick, picturesOf } from '../../src/effects/pixel-remix/choose';
import { Exit } from '../../src/effects/pixel-remix/exit';
import { oklab } from '../../src/effects/pixel-remix/guide';
import { Leveller, STEPS } from '../../src/effects/pixel-remix/levels';
import { LOOK, lookOf } from '../../src/effects/pixel-remix/look';
import { Pace } from '../../src/effects/pixel-remix/pace';
import { FEATURE, guideOf, measured, type Portrait } from '../../src/effects/pixel-remix/portrait';
import { RemixSession, UNUSED } from '../../src/effects/pixel-remix/session';
import type { Active } from '../../src/effects/runner';
import type { PosePoint } from '../../src/effects/types';
import type { Settings } from '../../src/shared/types';
import { DEFAULT_SETTINGS } from '../../src/state/settings';
import { opposite, parseCommand, vocabulary } from '../../src/triggers/parser';

const G = 96;
const N = G * G;
/** A square picture, brighter to the right, with a face in it whose eyes are marked. */
const portrait = (face = true): Portrait => {
  const rgba = new Uint8Array(64 * 64 * 4);
  for (let i = 0; i < 64 * 64; i++) {
    const [x, y] = [i % 64, i >> 6];
    const inside = x >= 8 && x < 56 && y >= 4;
    rgba.set([x * 4, x * 4, x * 4, !inside ? 0 : y >= 20 && y < 28 ? FEATURE : 255], i * 4);
  }
  const p = measured(64, rgba);
  return face ? { ...p, face: [0.5, 0.2, 0.8] } : p;
};

describe('help for dark clothes', () => {
  /** Cells of one shade, and a few much brighter ones. */
  const shades = (dark: number, spread: number, bright: number): [Float32Array, Uint8Array] => {
    const colours = new Float32Array(3000);
    for (let i = 0; i < 1000; i++) colours[3 * i] = i % 100 < bright ? 0.75 : dark + (spread * (i % 37)) / 37;
    return [colours, new Uint8Array(1000).fill(1)];
  };
  it('comes by itself for one shade only, and keeps the order from dark to bright', () => {
    const hoodie = new Leveller();
    const [colours, person] = shades(0.15, 0.08, 15);
    const before = colours.slice();
    hoodie.next(colours, person, 1000, 'auto', 0);
    expect(hoodie.helping).toBe(true);
    hoodie.apply(colours);
    const { curve } = hoodie;
    expect(curve!.length).toBe(STEPS);
    for (let i = 1; i < STEPS; i++) expect(curve![i]!).toBeGreaterThanOrEqual(curve![i - 1]!);
    const range = (c: Float32Array): number => {
      const l = Array.from({ length: 1000 }, (_, i) => c[3 * i]!).sort((a, b) => a - b);
      return l[800]! - l[100]!;
    };
    expect(range(colours)).toBeGreaterThan(range(before) * 3);

    const usual = new Leveller();
    usual.next(...shades(0.2, 0.6, 10), 1000, 'auto', 0);
    expect([usual.helping, usual.curve]).toEqual([false, null]);
    usual.next(...shades(0.2, 0.6, 10), 1000, 'strong', 5);
    expect(usual.curve).not.toBeNull();
    expect(usual.helping).toBe(false);
  });
  it('is off when it is switched off, and comes and goes slowly', () => {
    const l = new Leveller();
    const hoodie = shades(0.15, 0.08, 15);
    l.next(...hoodie, 1000, 'off', 0);
    expect(l.curve).toBeNull();
    l.next(...hoodie, 1000, 'auto', 1 / 30);
    const first = l.curve!.slice();
    for (let i = 0; i < 150; i++) l.next(...hoodie, 1000, 'auto', 1 / 30);
    const middle = 45;
    expect(Math.abs(first[middle]! - middle / 255)).toBeLessThan(
      Math.abs(l.curve![middle]! - middle / 255) / 5,
    );
    for (let i = 0; i < 300; i++) l.next(...hoodie, 1000, 'off', 1 / 30);
    expect(l.curve).toBeNull();
  });
});

describe('only the head', () => {
  const pose = (turned = 1): PosePoint[] =>
    Array.from({ length: 33 }, (_, i): PosePoint => {
      const [x, y] = { 2: [0.02, -0.01], 5: [-0.02, -0.01], 7: [0.05, 0], 8: [-0.05, 0], 9: [0.01, 0.07], 10: [-0.01, 0.07] }[i] ?? [0, 0.02]; // prettier-ignore
      return { x: 0.5 + (x! * turned) / 2, y: 0.4 + y!, visible: 1 };
    });
  it('is found between the ears, and stays as large from the side', () => {
    const head = headOf(pose(), 2)!;
    expect(head.x).toBeCloseTo(1);
    expect(head.y).toBeCloseTo(0.4);
    expect(head.tilt).toBeCloseTo(0);
    const side = headOf(pose(0.2), 2)!;
    expect(side.scale / head.scale).toBeGreaterThan(0.9);
    expect(headOf(null, 2)).toBeNull();
  });
  it('gets the next picture in the right size after the user came closer', () => {
    const first = layoutHead(portrait(), { x: 1, y: 0.4, scale: 0.2, tilt: 0 });
    const next = layoutHead(portrait(), { x: 1, y: 0.4, scale: 0.4, tilt: 0 }, G, first.grid);
    expect(next).toEqual(first);
  });
  it('has the face of the picture on it, and every cell stays in its outline', () => {
    const body: Body = { x: 1, y: 0.4, scale: 0.35, tilt: 0 };
    for (const p of [portrait(), portrait(false)]) {
      const { place, grid } = layoutHead(p, body);
      expect(place.own).toBe(true);
      expect(grid.side * body.scale).toBeGreaterThanOrEqual((G * 6) / 720 - 1e-9);
      const person = new Uint8Array(N);
      const cells = new Uint8Array(N * 4);
      for (let i = 0; i < N; i++) {
        const [x, y] = [i % G, Math.floor(i / G)];
        person[i] = Math.hypot((x - 48) / 16, (y - 50) / 24) < 1 ? 1 : 0;
        const v = (i * 7919) % 230;
        cells.set([v, v, v, person[i] ? 255 : 0], i * 4);
      }
      const answer = new RemixSession().next({ key: 1, size: G, cells, place, fresh: true, nearness: 0.3, ms: 2000, polish: true, levels: 'auto', eyes: true }); // prettier-ignore
      expect(answer.from.every((s, d) => (s !== UNUSED) === person[d]! > 0)).toBe(true);
      expect(new Set(answer.from).size).toBe(person.reduce((a, b) => a + b, 0) + 1);
      // The picture is bright on the right.
      const light = (from: number, to: number): number => {
        let [sum, n] = [0, 0];
        answer.from.forEach((s, d) => {
          if (s !== UNUSED && d % G >= from && d % G < to) [sum, n] = [sum + cells[s * 4]!, n + 1];
        });
        return sum / n;
      };
      expect(light(50, 60)).toBeGreaterThan(light(36, 46) + 40);
    }
  });
});

describe('another picture on the same grid', () => {
  it('stands at the same place, unless it is too large', () => {
    const body: Body = { x: 0.9, y: 0.6, scale: 0.4, tilt: 0 };
    const outline = { area: 0.3, middle: [0.9, 0.6] as [number, number], box: [0.5, 0.2, 1.3, 1] as const };
    const seen = { ...outline, box: [...outline.box] as [number, number, number, number] };
    const place = placeOn({ x: 0, y: 0, side: 3 }, portrait(), body, seen, G)!;
    expect(place.at[0]).toBeCloseTo(48);
    expect(placeOn({ x: 0, y: 0, side: 1 }, portrait(), body, seen, G)).toBeNull();
  });
  it('can have eyes that matter more', () => {
    const place = { portrait: portrait(), at: [48, 90] as [number, number] };
    const [plain, eyes] = [guideOf(place, G, 3000), guideOf(place, G, 3000, 2)];
    expect(Math.max(...plain.weight)).toBe(1);
    expect(Math.max(...eyes.weight)).toBe(2);
    expect(eyes.weight.filter((w) => w > 1.5).length).toBeGreaterThan(300);
    expect(oklab(plain.picture).length).toBe(N * 3);
  });
});

describe('the gallery', () => {
  const settings: Settings = {
    ...DEFAULT_SETTINGS,
    remixPictures: [{ id: 'a-b', name: 'My Dog!' }],
  };
  it('is gone through one by one, and starts again', () => {
    const all = picturesOf(settings.remixPictures).map((p) => p.id);
    expect(all.length).toBe(6);
    let s = settings;
    const seen = [chosen(s)];
    for (let i = 0; i < 6; i++) {
      s = { ...s, ...choosing(pick('next', s)!, s) };
      seen.push(chosen(s));
    }
    expect(seen).toEqual([...all, 'obama']);
    expect(pick('gone', s)).toBeNull();
    // Deleted.
    expect(chosen({ ...settings, effectParams: { remix: { picture: 'gone' } } })).toBe('obama');
  });
  it('listens to the names', () => {
    const known = vocabulary([], [], settings.remixPictures);
    for (const [said, meant] of [
      ['cloak remix', 'on:remix'],
      ['cloak remix me into obama', 'on:remix=obama'],
      ['cloak remix me into a cat', 'on:remix=cat'],
      ['cloak remix skull', 'on:remix=skull'],
      ['cloak remix me into my dog', 'on:remix=a-b'],
      ['cloak next picture', 'on:remix=next'],
      ['cloak replay remix', 'on:remix=again'],
      ['cloak stop remix', 'off:remix'],
      ['cloak remix off', 'off:remix'],
      ['cloak remix return', 'off:remix'],
      ['cloak remix cat return', 'off:remix'],
      ['cloak remix my head', 'on:remixhead'],
      ['cloak remix head return', 'off:remixhead'],
    ])
      expect(parseCommand(said!, true, true, known), said).toBe(meant);
    expect(parseCommand('cloak no remix cat', true, true, known)).not.toBe('on:remix=cat');
    expect(opposite('on:remix=next')).toBe('off:remix');
    // A name may still follow.
    expect(parseCommand('cloak remix', true, false, known)).toBeNull();
  });
});

describe('the settings', () => {
  it('are as in the plan until the user changes them', () => {
    const plain = Object.fromEntries(Object.entries(LOOK).map(([k, p]) => [k, p.default]));
    const look = { cells: 96, nearness: 0.3, style: 0, levels: 'auto', eyes: false, tint: 0 };
    expect(lookOf(plain)).toEqual(look);
    expect(lookOf({})).toEqual(look);
    expect(lookOf({ tint: 90, cells: '5', style: 'x', levels: '' })).toEqual({ ...look, tint: 0.25 });
    expect(lookOf({ strong: 1 }).nearness).toBeLessThan(0.05);
  });
  it('stay while the cells fly home, for the picture that was chosen', () => {
    let now = 0;
    const exit = new Exit(() => now);
    const run = (all: Active[]): Active[] => (exit.extend(all, true, 'cat'), all);
    expect(run([{ id: 'remixhead', params: { cells: '128' }, starts: 0 }])[0]!.params.picture).toBe('cat');
    // A scene can have one of its own.
    run([{ id: 'remix', params: { cells: '128', picture: 'skull' }, starts: 0 }]);
    now += 10;
    expect(run([])).toEqual([
      { id: 'remix', params: { cells: '128', picture: 'skull', leaving: true }, starts: 0 },
    ]);
  });
});

describe('on a slow computer', () => {
  it('does less step by step, and only if Cloak is slow altogether', () => {
    const pace = new Pace();
    const pass = (s: number, slow: boolean): void => {
      for (let t = 0; t < s; t += 0.1) pace.next(0.1, slow);
    };
    pass(20, false);
    expect([pace.simple, pace.polish(), pace.polish(), pace.coarse]).toEqual([false, true, true, false]);
    pass(4.5, true);
    expect([pace.simple, pace.coarse]).toEqual([true, false]);
    expect([pace.polish(), pace.polish()].filter(Boolean).length).toBe(1);
    pass(3.2, true);
    expect(pace.coarse).toBe(true);
    pass(3.2, true);
    expect([pace.polish(), pace.polish()]).toEqual([false, false]);
  });
});
