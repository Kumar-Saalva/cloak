import { describe, expect, it } from 'vitest';
import { createShaper } from '../../src/audio/pitch';
import { BOARD, renderSound } from '../../src/audio/sounds';
import { blend, hallSound, isVoice, THROAT, voiceParams, VOICES } from '../../src/audio/voices';
import { Spoken, wrap } from '../../src/effects/subtitles';
import { LiveTranslation } from '../../src/ml/translate';
import type { Settings } from '../../src/shared/types';
import { exportSettings, importSettings } from '../../src/state/backup';
import { DEFAULT_SETTINGS } from '../../src/state/settings';
import { opposite, parseCommand, vocabulary } from '../../src/triggers/parser';
import { rng } from '../snap-sample';

const RATE = 48_000;
/** Where a throat of a normal size lets the most sound through. */
const FORMANTS = [550, 1500, 2500];
/** A voice-like sound: a beat of `hz` whose overtones are strongest near the formants. */
const voice = (hz: number, seconds: number): Float32Array => {
  const out = new Float32Array(RATE * seconds);
  for (let h = 1; h * hz < 4000; h++) {
    const near = FORMANTS.reduce((s, f) => s + 1 / (1 + ((h * hz - f) / 120) ** 2), 0.05);
    for (let i = 0; i < out.length; i++)
      out[i] = out[i]! + ((0.4 * near) / h ** 0.5) * Math.cos((2 * Math.PI * hz * h * i) / RATE);
  }
  return out;
};
/** In blocks of 128, as an AudioWorklet gets them. */
const shift = (input: Float32Array, ratio: number): Float32Array => {
  const s = createShaper(RATE);
  const out = new Float32Array(input.length);
  for (let i = 0; i + 128 <= input.length; i += 128)
    s.process(input.subarray(i, i + 128), out.subarray(i, i + 128), ratio, ratio ** THROAT);
  return out;
};
/** Strength of one pitch. */
const strength = (x: Float32Array, hz: number): number => {
  let [re, im, n] = [0, 0, 0];
  for (let i = RATE / 4; i < x.length - 256; i++, n++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i - RATE / 4)) / (x.length - 256 - RATE / 4));
    re += w * x[i]! * Math.cos((2 * Math.PI * hz * i) / RATE);
    im += w * x[i]! * Math.sin((2 * Math.PI * hz * i) / RATE);
  }
  return Math.hypot(re, im) / n;
};
const loudness = (x: Float32Array): number => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);

describe('voice changer', () => {
  /** Share of the sound that is made of `hz` and its overtones. */
  const madeOf = (x: Float32Array, hz: number): number => {
    let power = 0;
    for (let h = 1; h * hz < 4500; h++) power += 2 * strength(x, h * hz) ** 2 * 4;
    return power / loudness(x) ** 2;
  };
  for (const hz of [80, 95, 140, 220, 310])
    for (const half of [-10, -5, 4, 7, 12])
      it(`moves a voice of ${hz} Hz by ${half} half tones, and nothing of it stays`, () => {
        const ratio = 2 ** (half / 12);
        const [before, after] = [voice(hz, 1.5), shift(voice(hz, 1.5), ratio)];
        const [was, is] = [madeOf(before, hz), madeOf(after, hz * ratio)];
        expect(is).toBeGreaterThan(was * 0.7);
        // Some overtones of both are in the same place, so a real voice of the new height is the measure.
        expect(madeOf(after, hz)).toBeLessThan(madeOf(voice(hz * ratio, 1.5), hz) + 0.1);
        expect(loudness(after) / loudness(before)).toBeGreaterThan(0.7);
        expect(loudness(after) / loudness(before)).toBeLessThan(1.4);
      });
  it('changes the throat apart from the height', () => {
    /** Where the sound is strongest below 1000 Hz: 550 Hz for a normal throat. */
    const throat = (x: Float32Array, hz: number): number => {
      let [sum, all] = [0, 0];
      for (let f = hz; f < 1000; f += hz) {
        const power = strength(x, f) ** 2;
        sum += f * power;
        all += power;
      }
      return sum / all;
    };
    const run = (ratio: number, size: number): number => {
      const [s, x] = [createShaper(RATE), voice(100, 1.5)];
      const out = new Float32Array(x.length);
      for (let i = 0; i + 128 <= x.length; i += 128)
        s.process(x.subarray(i, i + 128), out.subarray(i, i + 128), ratio, size);
      return throat(out, 100 * ratio);
    };
    const own = run(1, 1);
    for (const ratio of [0.75, 1.5]) expect(Math.abs(run(ratio, 1) / own - 1)).toBeLessThan(0.08);
    for (const size of [0.8, 1.3]) expect(Math.abs(run(1, size) / own / size - 1)).toBeLessThan(0.08);
  });
  it('has no clicks: neighbouring samples never jump', () => {
    const steepest = (x: Float32Array): number =>
      x.reduce(
        (m, v, i) => (i > RATE / 4 && i < x.length - 256 ? Math.max(m, Math.abs(v - x[i - 1]!)) : m),
        0,
      );
    for (const ratio of [0.6, 0.75, 1.5, 2])
      expect(steepest(shift(voice(130, 1.5), ratio))).toBeLessThan(
        steepest(voice(130, 1.5)) * Math.max(1, ratio) * 1.5,
      );
  });
  it('is late by 40 ms', () => {
    const click = new Float32Array(RATE / 2);
    click.fill(0.5, 9600, 9700);
    for (const ratio of [0.6, 1.5, 2]) {
      const at = shift(click, ratio).findIndex((v) => Math.abs(v) > 0.2);
      expect(at - 9600).toBeGreaterThan(RATE * 0.03);
      expect(at - 9600).toBeLessThan(RATE * 0.045);
    }
  });
  it('keeps settings within their limits', () => {
    expect(voiceParams('deep')).toEqual({ mix: 1, amount: 5 });
    expect(voiceParams('deep', { mix: 9, amount: -3 })).toEqual({ mix: 1, amount: VOICES.deep.amount.min });
    expect(voiceParams('echo', { amount: NaN })).toEqual(voiceParams('echo'));
    expect(isVoice('toString')).toBe(false);
  });
  it('leaves one voice alone at each end of the mix', () => {
    expect(blend(0)).toEqual([1, 0]);
    expect(blend(1)).toEqual([0, 1]);
    expect(blend(0.5)).toEqual([1, 1]);
  });
  it('the hall dies away', () => {
    const hall = hallSound(RATE, 2, rng(4));
    expect(loudness(hall.subarray(-RATE / 4))).toBeLessThan(loudness(hall.subarray(0, RATE / 4)) * 0.01);
  });
});

describe('soundboard', () => {
  it.each(BOARD.map((b) => b.id))('%s is loud enough, never too loud, and ends quietly', (id) => {
    const s = renderSound(id, RATE, true, rng(7));
    const peak = s.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    expect(s.every(Number.isFinite)).toBe(true);
    expect(peak).toBeGreaterThan(0.3);
    expect(peak).toBeLessThanOrEqual(0.81);
    expect(Math.abs(s[0]!)).toBeLessThan(0.02);
    expect(Math.abs(s.at(-1)!)).toBeLessThan(0.02);
    expect(s.length / RATE).toBeLessThan(4.5);
  });
  it('is not taken for something else by voice', () => {
    const known = vocabulary([], [{ id: 'abc', name: 'Bruh Moment!' }]);
    const say = (text: string) => parseCommand(text, false, true, known);
    expect(say('sound thunder')).toBe('sound:thunder');
    expect(say('play drum roll')).toBe('sound:drumroll');
    expect(say('thunder')).toBe('on:lightning');
    expect(say('sound bruh moment')).toBe('sound:abc');
    expect(say('stop sound')).toBe('sound:stop');
    expect(say('sound effects return')).toBe('set:whooshEnabled=off');
    expect(say('robot voice')).toBe('voice:robot');
    expect(say('echo')).toBe('on:echo');
    expect(say('echo voice')).toBe('voice:echo');
    expect(say('robot voice return')).toBe('voice:none');
    expect(say('normal voice')).toBe('voice:none');
    expect(say('normal')).toBe('normal');
    expect(say('avatar penguin')).toBe('avatar:penguin');
    expect(say('avatar penguin return')).toBe('off:avatar');
    expect(say('captions')).toBe('on:captions');
    expect(say('captions off')).toBe('off:captions');
    expect(opposite('voice:deep')).toBe('voice:none');
  });
});

describe('captions', () => {
  it('fits two lines and keeps the newest words', () => {
    expect(wrap('')).toEqual([]);
    expect(wrap('one two three', 7)).toEqual(['one two', 'three']);
    expect(wrap('a b c d e f', 3)).toEqual(['c d', 'e f']);
    expect(wrap('x'.repeat(100), 44)).toHaveLength(2);
    for (const l of wrap('it is raining cats and dogs outside of my window today and nobody has an umbrella'))
      expect(l.length).toBeLessThanOrEqual(44);
  });
  it('corrects the sentence in progress, joins finished ones, and goes away', () => {
    let now = 0;
    const s = new Spoken(() => now);
    s.hear('hello', '1', false);
    s.hear('hello every one', '1', false);
    expect(s.text).toBe('hello every one');
    s.hear('hello everyone', '1', true);
    s.hear('how', '2', false);
    expect(s.text).toBe('hello everyone how');
    now += 3400;
    expect(s.text).not.toBe('');
    now += 200;
    expect(s.text).toBe('');
    s.hear('next', '3', false);
    expect(s.text).toBe('next');
    s.clear();
    expect(s.text).toBe('');
  });
  it('translates only the newest words, and says so when Chrome cannot', async () => {
    const [texts, problems]: [string[], string[]] = [[], []];
    const asked: string[] = [];
    const g = globalThis as unknown as { Translator?: object };
    const t = new LiveTranslation({ onText: (x) => texts.push(x), onProblem: (x) => problems.push(x) });
    const settle = () => new Promise((r) => setTimeout(r, 5));
    expect(t.configure('en', '')).toBe(false);
    expect(t.configure('en', 'en')).toBe(false);
    expect(t.configure('en', 'hi')).toBe(true);
    await settle();
    expect(problems).toHaveLength(1);
    g.Translator = {
      availability: () => Promise.resolve('available'),
      create: () =>
        Promise.resolve({
          destroy: () => undefined,
          translate: async (x: string) => {
            asked.push(x);
            await settle();
            return x.toUpperCase();
          },
        }),
    };
    t.configure('en', 'es');
    await settle();
    expect(t.ready).toBe(true);
    for (const x of ['a', 'a b', 'a b c']) t.translate(x);
    await new Promise((r) => setTimeout(r, 60));
    expect(asked).toEqual(['a', 'a b c']);
    expect(texts).toEqual(['A', 'A B C']);
    delete g.Translator;
  });
});

describe('settings as a file', () => {
  const mine: Settings = {
    ...DEFAULT_SETTINGS,
    transition: 'dust',
    cameraId: 'secret-camera',
    avatarId: 'file-1',
    voices: { deep: { amount: 8 } },
    effectParams: { fog: { where: 'behind' } },
    gestures: { ...DEFAULT_SETTINGS.gestures, Thumb_Down: 'voice:robot' },
    scenes: [{ name: 'x', mode: 'ghost', effects: [{ id: 'fog', params: {} }] }],
    faceCalibration: { blink: [0, 1], jaw: [0, 1], brow: [0, 1], smile: [0, 1] },
    memeTriggers: [
      ...DEFAULT_SETTINGS.memeTriggers,
      {
        id: 'p',
        phrases: ['pic'],
        aliases: [],
        popup: { type: 'image', id: 'i' },
        enabled: true,
        sound: false,
      },
    ],
  };
  it('comes back the same, without devices, files or pictures', () => {
    const text = exportSettings(mine);
    expect(text).not.toMatch(/secret-camera|file-1|"pic"/);
    const { patch, skipped } = importSettings(text);
    expect(skipped).toEqual([]);
    const { memeTriggers, ...rest } = patch;
    expect(memeTriggers).toEqual(DEFAULT_SETTINGS.memeTriggers);
    const { transition, voices, effectParams, gestures, scenes, faceCalibration } = mine;
    expect(rest).toEqual({ transition, voices, effectParams, gestures, scenes, faceCalibration });
  });
  it('takes every default for valid', () => {
    const changed = Object.fromEntries(Object.entries(DEFAULT_SETTINGS));
    const { skipped } = importSettings(JSON.stringify({ app: 'cloak-settings', settings: changed }));
    // Those that belong to this computer, and a calibration that was never made.
    expect(skipped.sort()).toEqual(
      'avatarId backdropId boardSounds cameraId faceCalibration micId onboarded pillMinimized pillPos remixPictures snapLineId snapTaught'.split(
        ' ',
      ),
    );
  });
  it('keeps the favourites', () => {
    const { patch } = importSettings(exportSettings({ ...DEFAULT_SETTINGS, favourites: ['aura', 'snow'] }));
    expect(patch).toEqual({ favourites: ['aura', 'snow'] });
  });
  it('still takes files from before the wake word and Google recognition were removed', () => {
    const settings = { wakeEnabled: true, wakeModelId: 'x', voiceAllowCloud: true, fadeMs: 900 };
    const { patch, skipped } = importSettings(JSON.stringify({ app: 'cloak-settings', settings }));
    expect(patch).toEqual({ fadeMs: 900 });
    expect(skipped).toEqual([]);
  });
  it('turns down what does not fit', () => {
    const bad = {
      fadeMs: 'x',
      transition: 'explode',
      scenes: [{ name: 1 }],
      gestures: [],
      memeTriggers: [{}],
      nonsense: 1,
      cameraId: 'x',
      __proto__x: {},
      voiceEnabled: false,
    };
    const { patch, skipped } = importSettings(JSON.stringify({ app: 'cloak-settings', settings: bad }));
    expect(patch).toEqual({ voiceEnabled: false });
    expect(skipped).toHaveLength(8);
    for (const text of ['', '{}', '[]', 'null', '{"app":"other","settings":{}}'])
      expect(() => importSettings(text), text).toThrow(/Choose one that Cloak exported/);
  });
});
