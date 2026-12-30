import { describe, expect, it } from 'vitest';
import { EFFECTS, byId, layersOf, withDefaults } from '../../src/effects';
import { skeleton } from '../../src/effects/body';
import { raisedHand } from '../../src/effects/gestures';
import { Energy, isFist, isHeart, OneEuro } from '../../src/effects/hands';
import { EffectSet } from '../../src/pipeline/effect-set';
import { allScenes, BUILT_IN, withoutScene } from '../../src/state/scenes';
import { keywords } from '../../src/ui/keywords';
import { describe as say, opposite, parseCommand, vocabulary } from '../../src/triggers/parser';
import type { Point } from '../../src/shared/ml-protocol';
import { fist, hand, heart, person, point } from '../hand-poses';

const ASPECT = 16 / 9;

describe('catalogue', () => {
  it('has every effect of the plan, each complete and unique', () => {
    const wanted =
      'beauty bigeyes mask moustache glasses sunglasses tophat crown partyhat wizardhat catears bighead sparkles fire lasers surprise framing avatar blur image stars aurora waves synthwave beach ocean city fireplace portal rain snow lightning fog aura xray clones echo giant tiny hologram matrix cartoon sketch pixel thermal night glitch vhs ascii posterize confetti fireworks hearts draw strings charge energy raise emoji nametag timer brb captions remix remixhead';
    expect(EFFECTS.map((e) => e.id).sort()).toEqual(wanted.split(' ').sort());
    for (const e of EFFECTS) {
      expect(e.voice.length, e.id).toBeGreaterThan(0);
      expect(layersOf(e, withDefaults(e, {})).length, e.id).toBeGreaterThan(0);
    }
  });
  it('ignores saved values of the wrong type', () => {
    const blur = byId('blur')!;
    expect(withDefaults(blur, { strength: 'x' }).strength).toBe(blur.params.strength!.default);
    expect(withDefaults(blur, { strength: 1 }).strength).toBe(1);
  });
});

describe('voice', () => {
  it('starts and stops every effect by each of its names', () => {
    for (const e of EFFECTS)
      for (const v of e.voice) {
        expect(parseCommand(v, false), v).toBe(`on:${e.id}`);
        expect(parseCommand(`cloak ${v}`, true), v).toBe(`on:${e.id}`);
        for (const off of [`stop ${v}`, `${v} off`])
          expect(parseCommand(off, false), off).toBe(`off:${e.id}`);
      }
  });
  it.each([
    ['make it rain', 'on:rain'],
    ['make it snow', 'on:snow'],
    ['clone me', 'on:clones'],
    ['stop cloning', 'off:clones'],
    ['stop weather', 'stop:weather'],
    ['turn on the hologram', 'on:hologram'],
    ['turn off the hologram', 'off:hologram'],
    ['cancel night vision', 'off:night'],
    ['aura blue', 'colour:aura=#3b82ff'],
    ['blue aura', 'colour:aura=#3b82ff'],
    ['pen red', 'colour:draw=#ff3b3b'],
    ['step through the portal', 'step'],
    ['be right back', 'on:brb'],
    ['memes on', 'memes:on'],
    ['memes off', 'memes:off'],
    ['normal', 'normal'],
    ['stop all', 'normal'],
    ['vanish', 'vanish'],
    ['come back', 'return'],
    ['invisible hands', 'hands'],
    ['floating head', 'head'],
    ['clear drawing', 'erase'],
  ])('"%s" is %s', (text, intent) => expect(parseCommand(text, false)).toBe(intent));
  it.each([
    // What Chrome's recogniser made of clearly spoken commands.
    ['Or a blue', 'colour:aura=#3b82ff'],
    ['Star field', 'on:stars'],
    ['Norm normal', 'normal'],
    ['Tin tiny tiny tiny tiny tiny tiny', 'on:tiny'],
    ['Ask you', 'on:ascii'],
    ['Can you please make it rain now', 'on:rain'],
    ['I want a hologram', 'on:hologram'],
    ['no night vision', 'off:night'],
  ])('hears "%s" as %s', (text, intent) => expect(parseCommand(text, false)).toBe(intent));
  it('knows the scenes', () => {
    const known = vocabulary([{ name: 'wizard', mode: 'predator', effects: [] }]);
    expect(parseCommand('scene wizard', false, true, known)).toBe('scene:wizard');
    expect(parseCommand('scene wizard', false)).toBeNull();
  });
  it('ends any one thing with its name and "return"', () => {
    const known = vocabulary(BUILT_IN);
    const starts = known.filter(
      ([i]) => opposite(i) && !/^(colour|vanish|snap|step|voice:none|sound:stop)/.test(i),
    );
    expect(starts.length).toBeGreaterThan(60);
    for (const [intent, phrases] of starts)
      for (const p of phrases)
        for (const said of [`${p} return`, `stop ${p}`, `${p} off`])
          expect(parseCommand(`cloak ${said}`, true, true, known), said).toBe(opposite(intent));
    // Hundreds of phrases, which takes seconds while other tests run.
  }, 20_000);
  it.each([
    ['cloak return', 'return'],
    ['cloak ghost return', 'leave:ghost'],
    ['cloak floating head return', 'leave:head'],
    ['cloak headless return', 'leave:headless'],
    ['cloak vanish return', 'return'],
    ['cloak snap return', 'return'],
    ['cloak aura return', 'off:aura'],
    ['cloak blue aura return', 'off:aura'],
    ['cloak hand signs return', 'set:gestureEnabled=off'],
    ['cloak hand signs on', 'set:gestureEnabled=on'],
    ['cloak ai wall return', 'set:paintWall=off'],
    ['cloak a i wall', 'set:paintWall=on'],
    ['cloak AI wall on', 'set:paintWall=on'],
    ['cloak memes return', 'memes:off'],
    ['cloak return to normal', 'normal'],
    ['cloak no head', 'headless'],
    ['cloak banana return', null],
  ])('"%s" is %s', (text, intent) => expect(parseCommand(text, true)).toBe(intent));
  it('understands every word that the panel shows', () => {
    const known = vocabulary(BUILT_IN);
    for (const [, list] of keywords(BUILT_IN))
      for (const { say: start, end } of list) {
        if (start) expect(parseCommand(`cloak ${start}`, true, true, known), start).not.toBeNull();
        // "Undo" has nothing to end.
        if (start === 'undo') continue;
        const ended = parseCommand(`cloak ${end}`, true, true, known);
        expect(ended, end).toMatch(
          /^(off:|end:|leave:|voice:none$|sound:stop$|return$|normal$|undo$|memes:off|capture:cancel|set:.*=off)/,
        );
      }
    expect(parseCommand('cloak undo', true)).toBe('undo');
    expect(parseCommand('cloak clear drawing', true)).toBe('erase');
  });
  it('waits for the colour before it starts an aura', () => {
    expect(parseCommand('aura', false, false)).toBeNull();
    expect(parseCommand('aura', false, true)).toBe('on:aura');
  });
  it('ignores ordinary talk', () => {
    for (const t of [
      'so what do you think',
      'the rain has stopped here today',
      'big deal for us',
      'no thanks',
      'can you hear me now',
      'i would like to say something',
      'good morning everyone',
      'let us start with the report',
    ])
      expect(parseCommand(t, false), t).toBeNull();
  });
  it('names intents for people', () => {
    expect(say('on:night')).toBe('Night vision');
    expect(say('colour:aura=#ff3b3b')).toBe('Aura, red');
    expect(say('stop:weather')).toBe('weather off');
  });
});

describe('effect set', () => {
  it('replaces effects of the same group and stacks others', () => {
    const s = new EffectSet();
    for (const id of ['stars', 'rain', 'aurora', 'cartoon', 'snow']) s.start(id);
    expect(s.ids).toEqual(['rain', 'aurora', 'cartoon', 'snow']);
    s.stopAll('weather');
    expect(s.ids).toEqual(['aurora', 'cartoon']);
    s.stopAll();
    expect(s.ids).toEqual([]);
  });
  it('ends one-shot effects, and plays them again on request', () => {
    let now = 0;
    const s = new EffectSet(() => now);
    s.start('confetti');
    const [first] = s.active({});
    now = 3000;
    s.start('confetti');
    expect(s.active({})[0]!.starts).not.toBe(first!.starts);
    now = 8000;
    expect(s.ids).toEqual(['confetti']);
    now = 9000;
    expect(s.ids).toEqual([]);
  });
  it('lets a spoken colour win over the saved one', () => {
    const s = new EffectSet();
    s.start('aura', { colour: '#ff0000' });
    expect(s.active({ aura: { colour: '#00ff00' } })[0]!.params.colour).toBe('#ff0000');
  });
  it('refuses unknown effects', () => expect(new EffectSet().start('nope')).toBe(false));
});

describe('hands', () => {
  it('tells pointing, fist, open hand and heart apart', () => {
    const at: Point = [0.5, 0.5];
    expect([point, fist, hand].map((f) => isFist(f(at), ASPECT))).toEqual([false, true, false]);
    expect(isHeart(heart(at), ASPECT)).toBe(true);
    expect(isHeart([hand([0.3, 0.5]), hand([0.6, 0.5])], ASPECT)).toBe(false);
  });
  it('One-Euro steadies a trembling point and keeps up with a fast one', () => {
    const f = new OneEuro();
    const still = Array.from({ length: 60 }, (_, i) => f.next(0.5 + (i % 2 ? 0.004 : -0.004), 1 / 30)).slice(
      30,
    );
    expect(Math.max(...still) - Math.min(...still)).toBeLessThan(0.004);
    let last = 0;
    for (let i = 0; i < 15; i++) last = f.next(0.5 + i * 0.03, 1 / 30);
    expect(0.5 + 14 * 0.03 - last).toBeLessThan(0.03);
  });
  it('charges the energy ball and fires it with a push', () => {
    const e = new Energy();
    const both = (size: number): Point[][] => [hand([0.47, 0.5], size), hand([0.53, 0.5], size)];
    for (let i = 0; i < 30; i++) e.update(both(0.1), ASPECT, 1 / 30);
    expect(e.charge).toBeGreaterThan(0.7);
    // One hand missing for a moment changes nothing.
    e.update([hand([0.47, 0.5], 0.1)], ASPECT, 1 / 30);
    expect(e.charge).toBeGreaterThan(0.7);
    for (let i = 0; i < 8 && e.fired === null; i++) e.update(both(0.1 + i * 0.01), ASPECT, 1 / 30);
    expect(e.fired).not.toBeNull();
  });
  it('loses the charge when the hands part', () => {
    const e = new Energy();
    for (let i = 0; i < 30; i++) e.update([hand([0.47, 0.5]), hand([0.53, 0.5])], ASPECT, 1 / 30);
    for (let i = 0; i < 40; i++) e.update([hand([0.2, 0.5]), hand([0.8, 0.5])], ASPECT, 1 / 30);
    expect(e.charge).toBe(0);
    expect(e.fired).toBeNull();
  });
});

describe('body landmarks', () => {
  it('sees a raised hand, and not a lowered or hidden one', () => {
    expect(raisedHand(person())).toBe(false);
    expect(raisedHand(person({ raised: true }))).toBe(true);
    expect(raisedHand(person({ raised: true }).map((p, i) => (i === 16 ? { ...p, visible: 0.1 } : p)))).toBe(
      false,
    );
    expect(raisedHand(null)).toBe(false);
  });
  it('makes a skeleton that fits the shader', () => {
    const { ends, widths, skull } = skeleton(person(), ASPECT);
    expect(ends.length).toBe(widths.length);
    expect(ends.length / 4).toBeLessThanOrEqual(48);
    expect(ends.every(Number.isFinite)).toBe(true);
    expect(skull[2]).toBeGreaterThan(0);
  });
});

describe('scenes', () => {
  const none = { scenes: [], hiddenScenes: [] };
  it('come with effects that exist', () => {
    for (const s of BUILT_IN)
      for (const { id } of s.effects) expect(byId(id), `${s.name}: ${id}`).toBeDefined();
    expect(new Set(BUILT_IN.map((s) => s.name)).size).toBe(BUILT_IN.length);
  });
  it('are back for people who deleted them from their settings', () => {
    expect(allScenes(none)).toEqual(BUILT_IN);
  });
  it('can be deleted and replaced', () => {
    const mine = { name: 'Storm', mode: 'none' as const, effects: [] };
    const s = { scenes: [mine], hiddenScenes: [] };
    expect(allScenes(s).filter((x) => x.name.toLowerCase() === 'storm')).toEqual([mine]);
    expect(allScenes(withoutScene(none, 'space')).map((x) => x.name)).not.toContain('space');
    expect(withoutScene(s, 'Storm').scenes).toEqual([]);
  });
});
