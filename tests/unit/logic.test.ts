import { describe, expect, it, vi } from 'vitest';
import { editDistance, normalize, parseCommand } from '../../src/triggers/parser';
import { CommandRouter } from '../../src/triggers/router';
import { GestureHold } from '../../src/triggers/gesture-hold';
import { Watchdog } from '../../src/pipeline/watchdog';
import { Progress } from '../../src/pipeline/transition';
import { LOWEST, QualityController } from '../../src/pipeline/quality';
import { convexHull, HandMask } from '../../src/pipeline/hands';
import { findCloth, packTable, tableFromColour, tableFromScan, unpackTable } from '../../src/pipeline/cloth';
import { measureMask } from '../../src/ml/segmenter';
import type { Point } from '../../src/shared/ml-protocol';
import { CLOAK_CAMERA_ID as V, resolveRequest } from '../../src/pipeline/devices';

describe('parser', () => {
  it.each([
    ['Cloak, vanish', 'vanish'],
    ['clock vanish', 'vanish'],
    ['hey cloak go invisible please', 'vanish'],
    ['cloak visible', 'return'],
    ['cloak invisible', 'vanish'],
    ['Cloak come back.', 'return'],
    ['cloak capture the room', 'capture'],
    ['cloak go ghost', 'ghost'],
    ['cloak normal', 'normal'],
    ['cloak vanissh', 'vanish'],
  ])('%s -> %s', (text, intent) => expect(parseCommand(text, true)).toBe(intent));

  it.each([
    'vanish',
    'cloak',
    'cloak come',
    "cloak don't vanish",
    'I watched the magician and his cloak vanish on stage',
    'what time is it on the clock',
  ])('ignores "%s"', (text) => expect(parseCommand(text, true)).toBeNull());

  it.each([
    ['cloak predator', 'predator'],
    ['cloak floating head', 'head'],
    ['cloak only my head', 'head'],
    ['cloak headless', 'headless'],
    ['cloak invisible hands', 'hands'],
    ['cloak invisible clothes', 'clothes'],
    ['cloak magic cloth', 'chroma'],
    ['cloak teleport', 'teleport'],
    ['cloak snap', 'snap'],
  ])('%s -> %s', (text, intent) => expect(parseCommand(text, true)).toBe(intent));

  it('hears a less clear "Cloak" after "hey", once the sentence has ended', () => {
    for (const name of ['cloak', 'click', 'cook', 'quick', 'cork', 'coke', 'club'])
      expect(parseCommand(`hey ${name} vanish`, true)).toBe('vanish');
    expect(parseCommand('hey quick show', true, false)).toBeNull();
    expect(parseCommand('hey cloak vanish', true, false)).toBe('vanish');
  });
  it.each([
    'cook vanish',
    'hey look vanish',
    'hey claude vanish',
    'hey chloe vanish',
    'hey can you hide',
    'hey quick show me the other one',
    'hey quick question about the budget',
    'the magician let his cloak vanish',
  ])('is not called by "%s"', (text) => {
    expect(parseCommand(text, true)).toBeNull();
    // Nor by what comes on the way to it.
    const words = text.split(' ');
    for (let i = 1; i < words.length; i++)
      expect(parseCommand(words.slice(0, i).join(' '), true, false)).toBeNull();
  });
  it('is called in the middle of talking, by "hey"', () => {
    expect(parseCommand('and that is all I have to say hey cloak vanish', true)).toBe('vanish');
  });
  it('does not take "clothes" for the wake word', () => {
    expect(parseCommand('invisible clothes', false)).toBe('clothes');
    expect(parseCommand('hide my clothes please', false)).toBe('clothes');
  });
  it('waits when a longer command may follow', () => {
    expect(parseCommand('invisible', false, false)).toBeNull();
    expect(parseCommand('hide', false, false)).toBeNull();
    expect(parseCommand('invisible', false, true)).toBe('vanish');
    expect(parseCommand('invisible hands', false, false)).toBe('hands');
    expect(parseCommand('vanish', false, false)).toBe('vanish');
  });
  it('needs no wake word while push-to-talk is held', () => {
    expect(parseCommand('vanish', false)).toBe('vanish');
    expect(parseCommand('cloak vanish', false)).toBe('vanish');
  });
  it('normalises', () => {
    expect(normalize('Cloooak, VANISH!')).toEqual(['cloak', 'vanish']);
    expect(editDistance('kitten', 'sitting')).toBe(3);
  });
});

describe('router', () => {
  it('cools down repeats per intent but not across intents', () => {
    let t = 0;
    const run = vi.fn();
    const r = new CommandRouter(run, () => t);
    expect(r.dispatch('vanish', 'voice')).toBe(true);
    t = 500;
    expect(r.dispatch('vanish', 'voice')).toBe(false);
    expect(r.dispatch('return', 'voice')).toBe(true);
    expect(r.dispatch('vanish', 'ui')).toBe(true);
    t = 3000;
    expect(r.dispatch('vanish', 'voice')).toBe(true);
    expect(run).toHaveBeenCalledTimes(4);
  });
});

describe('gesture hold', () => {
  const V1 = [{ name: 'Victory', score: 0.9 }];
  const run = (g: GestureHold, from: number, to: number, hits = V1): number => {
    let fired = 0;
    for (let t = from; t <= to; t += 100) if (g.update(hits, t)) fired++;
    return fired;
  };
  it('fires once after 0.5 s and again only after release', () => {
    const g = new GestureHold('Victory');
    expect(run(g, 0, 400)).toBe(0);
    expect(run(g, 500, 3000)).toBe(1);
    expect(run(g, 3100, 3600, [])).toBe(0);
    expect(run(g, 3700, 4300)).toBe(1);
  });
  it('survives a short dropout and ignores weak scores', () => {
    const g = new GestureHold('Victory');
    run(g, 0, 300);
    g.update([], 400);
    expect(run(g, 500, 600)).toBe(1);
    expect(run(new GestureHold('Victory'), 0, 2000, [{ name: 'Victory', score: 0.3 }])).toBe(0);
  });
});

describe('watchdog', () => {
  const feed = (w: Watchdog, ms: number, ok: boolean, step: number, until: number): boolean => {
    let tripped = false;
    for (let t = 0; t <= until; t += step) tripped ||= w.sample(t, ms, ok);
    return tripped;
  };
  it('accepts healthy and slow-camera streams', () => {
    expect(feed(new Watchdog(), 20, true, 33, 10_000)).toBe(false);
    expect(feed(new Watchdog(), 20, true, 150, 10_000)).toBe(false);
  });
  it('trips on slow or failing frames, but not before 3 s', () => {
    expect(feed(new Watchdog(), 150, true, 150, 2900)).toBe(false);
    expect(feed(new Watchdog(), 150, true, 150, 3300)).toBe(true);
    expect(feed(new Watchdog(), 1, false, 33, 3300)).toBe(true);
  });
});

describe('transition progress', () => {
  it('reverses from where it is and stops at the ends', () => {
    const p = new Progress();
    expect(p.advance(true, 300, 600)).toBeCloseTo(0.5);
    expect(p.advance(false, 60, 600)).toBeCloseTo(0.4);
    expect(p.advance(false, 6000, 600)).toBe(0);
    expect(p.advance(true, 10, 0)).toBe(1);
  });
});

describe('adaptive quality', () => {
  const run = (q: QualityController, from: number, seconds: number, ms: number, waited = 0): number => {
    const end = from + seconds * 1000;
    for (let t = from; t < end; t += 33) q.sample(t, ms, waited);
    return end;
  };
  it('steps down one at a time while over budget, and back up with headroom', () => {
    const q = new QualityController();
    let t = run(q, 0, 1.5, 45);
    expect(q.level).toBe(1);
    expect(q.quality).toEqual({ particles: 0.4, refine: true, resolution: 1, secondaryEvery: 1 });
    t = run(q, t, 20, 45);
    expect(q.level).toBe(LOWEST);
    expect(q.quality).toMatchObject({ refine: false, resolution: 0.75, secondaryEvery: 3 });
    run(q, t, 60, 10);
    expect(q.level).toBe(0);
  });
  it('asks the models less often when they are what frames wait for, and lowers the sharpness last', () => {
    const q = new QualityController();
    const seen: object[] = [];
    let t = 0;
    for (let level = 0; level < LOWEST; level++) {
      while (q.level === level) t = run(q, t, 0.033, 45, 30);
      seen.push(q.quality);
    }
    expect(seen).toMatchObject([
      { secondaryEvery: 2, particles: 1 },
      { secondaryEvery: 3, particles: 1 },
      { secondaryEvery: 3, particles: 0.4, refine: true, resolution: 1 },
      { refine: false, resolution: 1 },
      { refine: false, resolution: 0.75 },
    ]);
  });
  it('ignores a single hiccup and does not flip back and forth', () => {
    const q = new QualityController();
    q.sample(0, 15);
    q.sample(33, 300);
    let t = run(q, 66, 5, 15);
    expect(q.level).toBe(0);
    // A machine that manages full quality only when it is at a lower level.
    let changes = 0;
    for (let level = 0; t < 180_000; t += 33) {
      q.sample(t, q.level === 0 ? 45 : 15);
      if (q.level !== level) changes++;
      level = q.level;
    }
    expect(changes).toBeLessThan(12);
  });
});

describe('hand mask', () => {
  const square = (x: number, y: number): Point[] => [
    [x, y],
    [x + 0.1, y],
    [x + 0.1, y + 0.1],
    [x, y + 0.1],
    [x + 0.05, y + 0.05],
  ];
  it('takes the outline only', () => expect(convexHull(square(0, 0))).toHaveLength(4));
  it('moves ahead of late landmarks, follows a hand the model has lost, then lets go', () => {
    const h = new HandMask();
    /** A speckled hand on a plain wall, its left edge at `x`. */
    const picture = (x: number): Uint8ClampedArray => {
      const d = new Uint8ClampedArray(256 * 144 * 4).fill(150);
      for (let v = 0; v < 16; v++)
        for (let u = 0; u < 26; u++)
          d.fill(
            80 + ((u * 37 + v * 61) % 90),
            ((v + 28) * 256 + u + x) * 4,
            ((v + 28) * 256 + u + x) * 4 + 3,
          );
      return d;
    };
    const left = (): number => Math.min(...(h.outlines()[0]?.map((p) => p[0] * 256) ?? []));
    h.follow(picture(50), 0);
    for (let f = 1; f <= 4; f++) h.follow(picture(50 + f * 9), f * 33);
    // Found in frame 0, but the answer comes four frames later.
    h.update([square(0.2, 0.2)], 0);
    const start = left();
    expect(start).toBeGreaterThan(50 + 36 - 10);
    expect(start).toBeLessThan(50 + 36 + 4);
    // The model finds nothing any more, and the hand turns round.
    for (let f = 1; f <= 8; f++) {
      h.follow(picture(86 - f * 9), 132 + f * 33);
      h.update([], 132 + f * 33);
    }
    expect(Math.abs(left() - (start - 72))).toBeLessThan(7);
    for (let f = 1; f <= 14; f++) h.follow(new Uint8ClampedArray(256 * 144 * 4), 396 + f * 33);
    expect(h.outlines()).toHaveLength(0);
  });
});

describe('magic cloth', () => {
  const w = 256;
  const h = 144;
  type Paint = (x: number, y: number) => number[];
  const picture = (paint: Paint): ImageData => {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) data.set([...paint(i % w, Math.floor(i / w)), 255], i * 4);
    return { data, width: w, height: h } as ImageData;
  };
  const share = (m: { data: Uint8Array }): number => m.data.filter((v) => v > 0).length / m.data.length;
  /** A face with white eyes, and a beige jumper. */
  const person: Paint = (x, y) =>
    y > 90
      ? [185, 178, 165]
      : y > 40 && y < 46 && ((x > 110 && x < 118) || (x > 134 && x < 142))
        ? [225, 224, 222]
        : [190, 140, 110];
  const mask = { width: w, height: h, coverage: 1, motion: 0, head: null, left: 0, right: 1 };
  const before = { image: picture(person), mask: { ...mask, data: new Uint8Array(w * h).fill(255) } };
  const towel =
    (light: number): Paint =>
    (x, y) =>
      x > 60 && x < 200 && y > 30 && y < 130
        ? (y % 20 < 14 ? [232, 230, 228] : [80, 105, 165]).map((v) => v * light)
        : person(x, y);

  it('finds a white striped towel, in other light too, but not eyes or a jumper', () => {
    const { table, alike } = tableFromScan(picture(towel(1)), before);
    expect(alike).toBeLessThan(0.02);
    expect(share(findCloth(before.image, table, 0.08))).toBe(0);
    for (const light of [0.85, 1, 1.08]) {
      const found = findCloth(picture(towel(light)), table, 0.08);
      expect(share(found)).toBeCloseTo((139 * 99) / (w * h), 1.5);
      expect(found.data[80 * w + 130]).toBe(255);
    }
  });
  it('says when the cloth has the colour of the clothes', () => {
    const jumper = picture((x, y) => (y > 30 ? [186, 178, 166] : person(x, y)));
    expect(tableFromScan(jumper, before).alike).toBeGreaterThan(0.12);
  });
  it('goes by a chosen colour, and survives being stored', () => {
    const table = unpackTable(packTable(tableFromColour('#1f9d4d')))!;
    const green = picture((x, y) => (x < 100 ? [28, 140, 70] : person(x, y)));
    expect(share(findCloth(green, table, 0.08))).toBeCloseTo(100 / w, 1);
    expect(unpackTable('nonsense')).toBeNull();
  });
});

describe('mask measurements', () => {
  const person = (from: number, to: number): Float32Array =>
    new Float32Array(100 * 50).map((_, i) => (i % 100 >= from && i % 100 < to ? 1 : 0));
  it('finds extent and motion', () => {
    const a = measureMask(person(20, 60), 100, 50, null);
    expect([a.left, a.right, a.motion]).toEqual([0.2, 0.6, 0]);
    expect(a.head?.[0]).toBeCloseTo(0.4);
    expect(a.head?.[1]).toBe(0);
    expect(measureMask(person(22, 62), 100, 50, a.data).motion).toBeCloseTo(0.4);
    expect(measureMask(person(40, 80), 100, 50, a.data).motion).toBe(1);
    expect(measureMask(person(0, 0), 100, 50, null)).toMatchObject({ left: 0, right: 1, coverage: 0 });
  });
});

describe('device resolution', () => {
  it.each([V, { exact: V }, { ideal: V }, [V], { exact: [V] }])('maps %j to the real camera', (deviceId) => {
    const r = resolveRequest({ deviceId, width: 1280 }, 'virtual', V, 'real');
    expect(r).toEqual({
      process: true,
      virtual: true,
      constraints: { width: 1280, deviceId: { exact: 'real' } },
    });
  });
  it('leaves other cameras alone in virtual mode and processes them in transparent mode', () => {
    const c = { deviceId: { exact: 'x' } };
    expect(resolveRequest(c, 'virtual', V, null)).toEqual({ process: false, virtual: false, constraints: c });
    expect(resolveRequest(true, 'transparent', V, null).process).toBe(true);
    expect(resolveRequest(false, 'transparent', V, null).process).toBe(false);
  });
  it('strips the fake id from advanced sets', () => {
    const r = resolveRequest({ advanced: [{ deviceId: V, width: 640 }] }, 'virtual', V, null);
    expect(r.constraints).toEqual({ advanced: [{ width: 640 }] });
  });
});
