import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemeTrigger } from '../../src/memes/match';
import { DEFAULT_SETTINGS } from '../../src/state/settings';
import { opposite, parseCommand, vocabulary } from '../../src/triggers/parser';
import { VoiceControl } from '../../src/triggers/voice';
import { keywords } from '../../src/ui/keywords';
import { allScenes } from '../../src/state/scenes';
import type { Settings } from '../../src/shared/types';

let rec: Fake;
let availability: Record<string, string>;
class Fake {
  processLocally = false;
  lang = '';
  onstart?: () => void;
  onresult?: (e: unknown) => void;
  start = vi.fn(() => this.onstart?.());
  abort = vi.fn();
  static available = (o: { langs: string[] }) =>
    Promise.resolve(availability[o.langs[0] ?? ''] ?? 'unavailable');
  constructor() {
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- lets the test drive the instance
    rec = this;
  }
  say(index: number, transcript: string, isFinal = false): void {
    const results = { length: index + 1, [index]: Object.assign([{ transcript }], { isFinal }) };
    this.onresult?.({ resultIndex: index, results });
  }
}

const host = {
  openMic: () => Promise.resolve({ readyState: 'live', stop: vi.fn() } as unknown as MediaStreamTrack),
  onIntent: vi.fn((_: string) => true),
  isOn: vi.fn((i: string) => i === 'ghost'),
  onHeard: vi.fn(),
  onCalled: vi.fn(),
  onSpeech: vi.fn(),
  onState: vi.fn(),
};
async function voice(patch: Partial<Settings> = {}): Promise<VoiceControl> {
  const v = new VoiceControl(host);
  await v.configure({ ...DEFAULT_SETTINGS, ...patch }, true);
  await new Promise((r) => setTimeout(r, 5));
  return v;
}

beforeEach(() => {
  vi.clearAllMocks();
  rec = undefined as unknown as Fake;
  availability = { 'en-IN': 'available' };
  vi.stubGlobal('window', { SpeechRecognition: Fake });
});

it('never uses the cloud', async () => {
  availability = { 'en-IN': 'downloadable' };
  await voice();
  expect(rec).toBeUndefined();
  expect(host.onState).toHaveBeenLastCalledWith('needs-download', 'en-IN');
  // Not even for someone who allowed it in an older version.
  await voice({ voiceAllowCloud: true, voicePrivacy: 'open' } as Partial<Settings>);
  expect(rec).toBeUndefined();
  availability = { 'en-IN': 'available' };
  await voice({ voicePrivacy: 'open' });
  expect(rec.processLocally).toBe(true);
});

describe('hints to Chrome', () => {
  class Phrase {
    constructor(
      readonly phrase: string,
      readonly boost: number,
    ) {}
  }
  const memeTriggers: MemeTrigger[] = ['hot pie', 'gem'].map((phrase) => ({
    id: phrase,
    phrases: [phrase],
    aliases: [],
    popup: { type: 'emoji', text: '💎' },
    enabled: true,
    sound: false,
  }));
  const given = (): string[] =>
    ((rec as unknown as { phrases?: Phrase[] }).phrases ?? []).map((p) => p.phrase);
  beforeEach(() => vi.stubGlobal('window', { SpeechRecognition: Fake, SpeechRecognitionPhrase: Phrase }));

  it('names the meme phrases, only while memes are on', async () => {
    await voice();
    expect(given()).toEqual([]);
    const v = await voice({ memesEnabled: true, memeTriggers });
    expect(given()).toEqual(['hot pie', 'gem']);
    const first = rec;
    await v.configure({ ...DEFAULT_SETTINGS, memesEnabled: true, memeTriggers, memeCooldownS: 3 }, true);
    expect(rec).toBe(first);
    const [one] = memeTriggers;
    await v.configure({ ...DEFAULT_SETTINGS, memesEnabled: true, memeTriggers: [one!] }, true);
    expect(given()).toEqual(['hot pie']);
  });

  it('goes on without them where Chrome refuses them', async () => {
    vi.useFakeTimers();
    const v = new VoiceControl(host);
    await v.configure({ ...DEFAULT_SETTINGS, memesEnabled: true, memeTriggers }, true);
    await vi.advanceTimersByTimeAsync(10);
    expect(given()).toHaveLength(2);
    const first = rec as Fake & { onerror?: (e: unknown) => void; onend?: () => void };
    first.onerror?.({ error: 'phrases-not-supported' });
    first.onend?.();
    await vi.advanceTimersByTimeAsync(1000);
    expect(rec).not.toBe(first);
    expect(given()).toEqual([]);
    vi.useRealTimers();
  });
});

it('says so when Chrome has a speech pack that never starts', async () => {
  vi.useFakeTimers();
  const v = new VoiceControl(host);
  class Dead extends Fake {
    override start = vi.fn(() => void setTimeout(() => (this as unknown as { onend(): void }).onend(), 1));
  }
  vi.stubGlobal('window', { SpeechRecognition: Dead });
  await v.configure({ ...DEFAULT_SETTINGS, memesEnabled: true }, true);
  await vi.advanceTimersByTimeAsync(4000);
  expect(host.onState).toHaveBeenLastCalledWith('error', expect.stringContaining('does not start'));
  vi.useRealTimers();
});

it('asks for the accurate model for captions only, and only where Chrome has it', async () => {
  const asked: unknown[] = [];
  class Better extends Fake {
    quality = 'command';
    static override available = (o: { langs: string[]; quality?: string }) => {
      asked.push(o.quality);
      return Promise.resolve(o.quality === 'dictation' && !has ? 'unavailable' : 'available');
    };
  }
  Object.defineProperty(Better.prototype, 'quality', { value: 'command', writable: true });
  vi.stubGlobal('window', { SpeechRecognition: Better });
  const used = (): string => (rec as Better).quality;
  let has = true;
  const v = await voice();
  expect(asked).toEqual([undefined]);
  await v.configure(DEFAULT_SETTINGS, true, true);
  expect(used()).toBe('dictation');
  has = false;
  await v.configure(DEFAULT_SETTINGS, true, false);
  await v.configure(DEFAULT_SETTINGS, true, true);
  expect(used()).toBe('command');
});

it('falls back to US English on-device', async () => {
  availability = { 'en-IN': 'unavailable', 'en-US': 'available' };
  await voice();
  expect([rec.lang, rec.processLocally]).toEqual(['en-US', true]);
});

it('skips words from before the key press, in that utterance only', async () => {
  const v = await voice();
  const now = vi.spyOn(performance, 'now').mockReturnValue(0);
  rec.say(0, 'and then they vanish');
  now.mockReturnValue(1500);
  v.setPtt(true);
  rec.say(0, 'and then they vanish');
  expect(host.onIntent).not.toHaveBeenCalled();
  rec.say(1, 'come back');
  expect(host.onIntent).toHaveBeenCalledExactlyOnceWith('return');
  now.mockRestore();
});

it('accepts a command whose first word came just before the key registered', async () => {
  const v = await voice();
  rec.say(0, 'vanish');
  v.setPtt(true);
  rec.say(0, 'vanish', true);
  expect(host.onIntent).toHaveBeenCalledExactlyOnceWith('vanish');
});

it('fires once per utterance as interim results grow', async () => {
  await voice({ voicePrivacy: 'open' });
  rec.say(0, 'cloak');
  rec.say(0, 'cloak vanish');
  rec.say(0, 'cloak vanish', true);
  expect(host.onIntent).toHaveBeenCalledExactlyOnceWith('vanish');
  rec.say(1, 'vanish', true);
  expect(host.onIntent).toHaveBeenCalledTimes(1);
});

it('waits for a command after "hey Cloak" and a pause, but not for long', async () => {
  await voice({ voicePrivacy: 'open', memesEnabled: true });
  const now = vi.spyOn(performance, 'now').mockReturnValue(0);
  rec.say(0, 'hey');
  rec.say(0, 'hey cloak');
  rec.say(0, 'Hey Cloak.', true);
  expect(host.onCalled).toHaveBeenCalledTimes(1);
  now.mockReturnValue(3000);
  rec.say(1, 'vanish', true);
  expect(host.onIntent).toHaveBeenCalledExactlyOnceWith('vanish');
  // One command for each call, and it is not something said to the others.
  rec.say(2, 'return', true);
  expect(host.onIntent).toHaveBeenCalledTimes(1);
  expect(host.onSpeech.mock.calls.map(([t]: string[]) => t)).toEqual(['hey', 'return']);
  now.mockReturnValue(10_000);
  rec.say(3, 'hey cloak', true);
  now.mockReturnValue(17_000);
  rec.say(4, 'vanish', true);
  expect(host.onIntent).toHaveBeenCalledTimes(1);
  now.mockRestore();
});

it('does not wait after "hey Cloak" when it only listens with the key held', async () => {
  await voice();
  rec.say(0, 'hey cloak', true);
  rec.say(1, 'vanish', true);
  expect(host.onCalled).not.toHaveBeenCalled();
  expect(host.onIntent).not.toHaveBeenCalled();
});

it('gives Chrome no hints, which make it stutter, and understands a stutter anyway', async () => {
  const v = await voice();
  expect(rec).not.toHaveProperty('phrases');
  v.setPtt(true);
  rec.say(0, 'Vanish vanish vanish vanish vanish vanish vanish vanish', true);
  expect(host.onIntent).toHaveBeenCalledExactlyOnceWith('vanish');
});

it('listens again when Meet changes the microphone', async () => {
  const v = await voice();
  const before = rec;
  v.micChanged();
  await new Promise((r) => setTimeout(r, 5));
  expect(before.abort).toHaveBeenCalled();
  expect(rec).not.toBe(before);
  expect(rec.start).toHaveBeenCalled();
});

it('waits for "return" after the name of a mode that is on', async () => {
  const v = await voice();
  v.setPtt(true);
  rec.say(0, 'ghost');
  expect(host.onIntent).not.toHaveBeenCalled();
  rec.say(0, 'ghost return', true);
  expect(host.onIntent).toHaveBeenCalledExactlyOnceWith('leave:ghost');
  rec.say(1, 'predator');
  expect(host.onIntent).toHaveBeenLastCalledWith('predator');
});

/** Every phrase of the panel's table, spoken word by word as Chrome sends it, does what the table says. */
describe('every command in the panel', () => {
  const scenes = allScenes(DEFAULT_SETTINGS);
  const known = vocabulary(scenes);
  const meaning = (say: string): string | undefined => known.find(([, all]) => all.includes(say))?.[0];
  const table = keywords(scenes).flatMap(([, list]) => list);
  const speak = async (say: string, open: boolean): Promise<string[]> => {
    host.onIntent.mockClear();
    const v = await voice({ voicePrivacy: open ? 'open' : 'ptt' });
    if (!open) v.setPtt(true);
    const words = `${open ? 'hey cloak ' : ''}${say}`.split(' ');
    words.forEach((_, i) => rec.say(0, words.slice(0, i + 1).join(' ')));
    rec.say(0, words.join(' '), true);
    return host.onIntent.mock.calls.map(([i]) => i);
  };
  it.each([true, false])(
    'starts it (after "hey Cloak": %s)',
    async (open) => {
      for (const { say } of table) if (say) expect(await speak(say, open), say).toEqual([meaning(say)]);
    },
    30_000,
  );
  it.each([true, false])(
    'ends it, also when it was not on (after "hey Cloak": %s)',
    async (open) => {
      for (const { say, end } of table) {
        if (!end) continue;
        const start = meaning(say);
        const wanted = meaning(end) ?? (start && opposite(start as never));
        expect((await speak(end, open)).at(-1), end).toBe(wanted);
      }
    },
    30_000,
  );
  it('ends it at once when it is on, without starting it again', async () => {
    host.isOn.mockReturnValue(true);
    for (const say of ['robot voice', 'avatar cat', 'scene beach', 'remix cat', 'hand signs', 'vanish'])
      expect(await speak(`${say} return`, true), say).toEqual([opposite(meaning(say) as never)]);
    host.isOn.mockImplementation((i: string) => i === 'ghost');
  });
  it('also ends what was begun after "hey Cloak" and a pause', async () => {
    await voice({ voicePrivacy: 'open' });
    rec.say(0, 'hey cloak', true);
    rec.say(1, 'robot voice');
    rec.say(1, 'robot voice return', true);
    expect(host.onIntent.mock.calls).toEqual([['voice:robot'], ['voice:none']]);
  });
  it('waits for the rest of "stop …"', () => {
    expect(parseCommand('stop hide', false, false)).toBeNull();
    expect(parseCommand('stop hide hands', false, false)).toBe('leave:hands');
  });
  it('does not take "lock" for "clock"', () => {
    expect(parseCommand('lock exposure', false)).toBe('set:lockExposure=on');
  });
  it('knows long names that the user gave', () => {
    const own = vocabulary([], [{ id: 's', name: 'We are the champions my friend' }]);
    expect(parseCommand('hey cloak sound we are the champions my friend', true, true, own)).toBe('sound:s');
  });
});

describe('what Chrome makes of commands', () => {
  // Written down by Chrome 159 on the computer, from six voices.
  const known = vocabulary(allScenes(DEFAULT_SETTINGS));
  const hear = (text: string, key = false, on: string[] = []): string | null =>
    parseCommand(text, !key, true, known, (i) => on.includes(i));
  it.each([
    ['Hey cloak seen when to return', 'end:winter'],
    ['Hey cloak sing party return', 'end:party'],
    ['Hey cloak it’s in Winter', 'scene:winter'],
    ['Hey clerk sun snap', 'sound:snap'],
    ['Hey cloak sun Thunder', 'sound:thunder'],
    ['Hey clock means return', 'memes:off'],
    ['Hey cloak roadless', 'headless'],
    ['Take look Echo boys return', 'voice:none'],
    ['Hey clock exposure law', 'set:lockExposure=on'],
    ['Hey Clark Stars', 'on:stars'],
    ['Hey clog stop town', 'sound:stop'],
    ['Hey cloak Avatar title return', 'off:avatar'],
    ['Hey cloak remix cat got written', 'off:remix'],
  ])('%s', (text, intent) => expect(hear(text)).toBe(intent));
  it.each([
    ['Soundblazer', 'sound:laser'],
    ['Hey guys', 'on:bigeyes'],
    ['Beecherdown', 'off:beach'],
    ['Remix a bomber return', 'off:remix'],
  ])('%s, with the key held', (text, intent) => expect(hear(text, true)).toBe(intent));
  it('takes a "return" for what is on', () => {
    expect(hear('hey cloak waste return')).toBeNull();
    expect(hear('hey cloak waste return', false, ['on:waves'])).toBe('off:waves');
    expect(hear('parts return', true, ['on:hearts'])).toBe('off:hearts');
  });
  it('does not switch a thing off again when Chrome repeats itself', async () => {
    const on = new Set<string>();
    host.isOn.mockImplementation((i: string) => on.has(i));
    host.onIntent.mockImplementation((i: string) => !!on.add(i));
    const v = await voice();
    v.setPtt(true);
    rec.say(0, 'chip bunk', true);
    rec.say(0, 'chip bunk', true);
    expect(host.onIntent.mock.calls).toEqual([['voice:chipmunk']]);
    host.onIntent.mockImplementation(() => true);
    host.isOn.mockImplementation((i: string) => i === 'ghost');
  });
  it.each(
    [
      'hey guys how are you|hey look at this|hey look it’s raining|take a look at the slides|hey look snow',
      'hey cool hat|hey cool glasses|hey cool background|hey cool thanks|hey look fireworks|hey look a cat',
      'let’s take a look at the next picture|hey google set a timer|hey Clark are you there|hey Claude can you check',
      'a quick question about the budget|a quote from the client|pickled onions are great|the clock stopped',
      'a cloak of invisibility|hey clean the room please|hey close the door|hey Luke how is it going',
      'he took a normal return|let’s go through the return policy|hey Carl stop sharing please|take a break',
    ].flatMap((l) => l.split('|')),
  )('leaves “%s” alone', (text) => expect(hear(text)).toBeNull());
  it('is quick enough for Meet’s page', () => {
    hear('hey cloak warm up');
    const from = performance.now();
    for (let i = 0; i < 50; i++) hear(`hey cloak something else ${i} entirely`);
    expect((performance.now() - from) / 50).toBeLessThan(15);
  });
});
