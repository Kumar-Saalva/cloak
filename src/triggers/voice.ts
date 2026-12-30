import type { Intent, Settings, VoiceState } from '../shared/types';
import { allScenes } from '../state/scenes';
import {
  describe,
  isCall,
  isCalled,
  normalize,
  opposite,
  parseCommand,
  vocabulary,
  type Vocabulary,
} from './parser';

/** Words said while holding the key are often recognised just after it is released. */
const PTT_TAIL_MS = 2500;
/** Speaking and pressing the key together is normal, so words this recent still count. */
const PTT_LEAD_MS = 1000;
/** After "hey Cloak" and a pause, a command may follow for this long. */
const CALLED_MS = 6000;
const RESTART_MS = 300;
const MAX_BACKOFF_MS = 30_000;
const DOWNLOAD_POLL_MS = 3000;

export interface VoiceHost {
  /** The user's own raw microphone, never tab or call audio. */
  openMic(): Promise<MediaStreamTrack>;
  onIntent(intent: Intent): boolean;
  /** Whether what this command starts is on already. */
  isOn(intent: Intent): boolean;
  onHeard(text: string, understood: boolean): void;
  /** "Hey Cloak" was said, and the command is still to come. */
  onCalled(): void;
  /** Everything said while no command is expected, for memes and captions. `key` names the utterance. */
  onSpeech(text: string, key: string, final: boolean): void;
  onState(state: VoiceState, detail: string): void;
}

/** Always on this computer: without a speech pack for it, voice commands are not there. */
interface Engine {
  lang: string;
  /** Chrome's more accurate model, for captions, on computers that have it. */
  dictation?: boolean;
}

/**
 * How strongly Chrome is told to expect the meme phrases. Measured with Chrome 159: at 2 it finds more of
 * them and invents none in ordinary speech; from 5 on it stutters, the same word three times.
 */
const HINT = 2;
const MAX_HINTS = 60;
/** For words on their own, which it hears in a sentence of its own making: see `lone-words.ts`. */
export const LONE_HINT = 3;
/** A speech pack that never starts is broken; Chrome only says "aborted". */
const DEAD_STARTS = 3;

function speechGlobals(): {
  Recognition?: CloakRecognitionClass;
  Phrase?: new (phrase: string, boost: number) => unknown;
} {
  const w = window as unknown as Record<string, unknown>;
  return {
    Recognition: (w.SpeechRecognition ?? w.webkitSpeechRecognition) as CloakRecognitionClass | undefined,
    Phrase: w.SpeechRecognitionPhrase as (new (phrase: string, boost: number) => unknown) | undefined,
  };
}

/** What a meme may be set off by, as said. */
const hints = (s: Settings): string[] =>
  s.memesEnabled ? s.memeTriggers.filter((t) => t.enabled).flatMap((t) => t.phrases) : [];

const RELEVANT = ['voiceEnabled', 'voiceLang', 'voicePrivacy', 'micId', 'memesEnabled'] as const;

export class VoiceControl {
  private rec: CloakRecognition | null = null;
  private mic: MediaStreamTrack | null = null;
  private settings: Settings | null = null;
  private live = false;
  /** Captions need every word. */
  private transcribe = false;
  private engine: Engine | null = null;
  /** Bumped by every restart, so late callbacks of an older run do nothing. */
  private run = 0;
  /** Utterance numbers begin again with every start. */
  private starts = 0;
  private failures = 0;
  /** Set when Chrome refuses hints for this language. */
  private noHints = false;
  private pttDown = false;
  private pttUntil = 0;
  /** The utterance in progress, and the words it already had when the key went down: not commands. */
  private current = { index: -1, words: 0, since: 0 };
  private pttSkip = { index: -1, words: 0 };
  /** Whether anything was recognised during the current key press. */
  private heard = false;
  /** What each utterance has done so far. */
  private readonly handled = new Map<number, Intent>();
  /** The utterance that was only "hey Cloak", until when a command may follow it, and the one that did. */
  private called = { index: -1, until: 0, answer: -1 };
  private known: Vocabulary = vocabulary();

  constructor(
    private readonly host: VoiceHost,
    private readonly hint = HINT,
  ) {}

  /** A command is being said or may follow. */
  get expecting(): boolean {
    return performance.now() < Math.max(this.pttUntil, this.called.until);
  }

  /** Applies settings; `live` is whether Meet currently uses the camera or mic through Cloak. */
  async configure(settings: Settings, live: boolean, transcribe = false): Promise<void> {
    const before = this.settings;
    const same =
      this.live === live &&
      this.transcribe === transcribe &&
      before &&
      RELEVANT.every((k) => before[k] === settings[k]) &&
      hints(before).join() === hints(settings).join();
    if (
      before?.scenes !== settings.scenes ||
      before?.hiddenScenes !== settings.hiddenScenes ||
      before?.boardSounds !== settings.boardSounds ||
      before?.remixPictures !== settings.remixPictures
    )
      this.known = vocabulary(allScenes(settings), settings.boardSounds, settings.remixPictures);
    this.settings = settings;
    this.live = live;
    this.transcribe = transcribe;
    if (!same) await this.restart();
  }

  /** Listens again, through the microphone that `openMic` gives now. */
  micChanged(): void {
    if (this.rec) void this.restart();
  }

  async install(): Promise<void> {
    const { Recognition } = speechGlobals();
    const { settings } = this;
    if (!Recognition?.install || !settings) return;
    this.host.onState('downloading', settings.voiceLang);
    let problem = '';
    for (const lang of new Set([settings.voiceLang, 'en-US'])) {
      const o = { langs: [lang], processLocally: true };
      try {
        if ((await Recognition.available?.(o)) === 'unavailable') continue;
        if (await Recognition.install(o)) {
          await this.restart();
          return;
        }
        problem = `Chrome could not download ${lang}`;
      } catch (e) {
        problem = String(e);
      }
    }
    this.host.onState('error', problem || 'No speech pack exists for this language');
  }

  setPtt(down: boolean): void {
    if (down === this.pttDown) return;
    this.pttDown = down;
    this.pttUntil = down ? Infinity : performance.now() + PTT_TAIL_MS;
    if (down) {
      this.heard = false;
      const recent = performance.now() - this.current.since < PTT_LEAD_MS;
      this.pttSkip = recent ? { index: -1, words: 0 } : this.current;
      this.handled.clear();
    }
    if (!down)
      setTimeout(() => {
        if (!this.pttDown && !this.heard && this.rec) this.host.onHeard('', false);
      }, PTT_TAIL_MS);
  }

  /** The language in which words come, such as 'en'. */
  get language(): string {
    return (this.engine?.lang ?? this.settings?.voiceLang ?? 'en').split('-')[0] ?? 'en';
  }

  private async restart(): Promise<void> {
    const run = ++this.run;
    this.failures = 0;
    this.engine = null;
    this.stopRecognition();
    const { settings } = this;
    const { Recognition } = speechGlobals();
    if (!settings || (!settings.voiceEnabled && !settings.memesEnabled && !this.transcribe))
      return this.host.onState('off', '');
    if (!Recognition) return this.host.onState('unavailable', 'This browser has no speech recognition');
    if (!this.live) return this.host.onState('idle', 'Starts with your camera');
    const found = await this.pickEngine(Recognition, settings, run);
    if (run !== this.run || !found) return;
    this.engine = found;
    this.start();
  }

  private async pickEngine(
    Recognition: CloakRecognitionClass,
    s: Settings,
    run: number,
  ): Promise<Engine | null> {
    let state: VoiceState = 'unavailable';
    // Indian English may have no local pack, and US English understands these few words well.
    for (const lang of new Set([s.voiceLang, 'en-US'])) {
      const a = await Recognition.available?.({ langs: [lang], processLocally: true }).catch(
        () => 'unavailable' as const,
      );
      if (a === 'available') return { lang, dictation: await this.dictation(Recognition, lang) };
      if (a === 'downloading') state = 'downloading';
      else if (a === 'downloadable' && state === 'unavailable') state = 'needs-download';
    }
    if (run !== this.run) return null;
    if (state === 'downloading')
      setTimeout(() => {
        if (run === this.run) void this.restart();
      }, DOWNLOAD_POLL_MS);
    this.host.onState(state, state === 'unavailable' ? 'No on-device speech for this language' : s.voiceLang);
    return null;
  }

  /** Commands do not need the bigger model, and it is not downloaded without being asked for. */
  private async dictation(Recognition: CloakRecognitionClass, lang: string): Promise<boolean> {
    if (!this.transcribe || !('quality' in Recognition.prototype)) return false;
    const o = { langs: [lang], processLocally: true, quality: 'dictation' as const };
    return (await Recognition.available?.(o).catch(() => null)) === 'available';
  }

  private start(): void {
    const { engine } = this;
    const { Recognition, Phrase } = speechGlobals();
    if (!Recognition || !engine || this.rec) return;
    const rec = new Recognition();
    this.rec = rec;
    this.starts++;
    rec.lang = engine.lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.processLocally = true;
    if (engine.dictation) rec.quality = 'dictation';
    // Commands get no hints: they are heard well without, and stuttered with them ("vanish vanish vanish").
    const expected = this.settings && !this.noHints ? hints(this.settings).slice(0, MAX_HINTS) : [];
    if (Phrase && expected.length)
      try {
        rec.phrases = expected.map((p) => new Phrase(p, this.hint));
      } catch {
        this.noHints = true;
      }
    let started = false;
    rec.onstart = () => {
      started = true;
      this.handled.clear();
      this.current = { index: -1, words: 0, since: 0 };
      this.pttSkip = { index: -1, words: 0 };
      this.called.index = this.called.answer = -1;
      this.host.onState('listening', `${engine.lang}, on-device`);
    };
    rec.onresult = (e) => {
      this.failures = 0;
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r?.[0]) this.transcript(i, r[0].transcript, r.isFinal);
      }
    };
    rec.onerror = (e) => {
      if (e.error === 'no-speech' || e.error === 'aborted') return;
      // Then it goes on without them.
      if (e.error === 'phrases-not-supported') return void (this.noHints = true);
      this.failures++;
      this.host.onState('error', e.error);
    };
    rec.onend = () => {
      if (this.rec !== rec) return;
      if (!started && ++this.failures === DEAD_STARTS)
        this.host.onState('error', 'Chrome’s speech recognition does not start. Restart Chrome');
      this.again();
    };
    void this.listen(rec);
  }

  /** Recognition ends by itself after silence or errors; back off only for errors. */
  private again(): void {
    const { run } = this;
    this.rec = null;
    setTimeout(
      () => {
        if (run === this.run) this.start();
      },
      Math.min(MAX_BACKOFF_MS, RESTART_MS * 2 ** this.failures),
    );
  }

  private async listen(rec: CloakRecognition): Promise<void> {
    try {
      let { mic } = this;
      if (mic?.readyState !== 'live') mic = await this.host.openMic();
      if (this.rec !== rec) {
        if (mic !== this.mic) mic.stop();
        return;
      }
      this.mic = mic;
      rec.start(mic);
    } catch (e) {
      if (this.rec !== rec) return;
      this.host.onState('error', String(e));
      // The microphone may be plugged in again.
      this.failures++;
      this.again();
    }
  }

  private stopRecognition(): void {
    const { rec } = this;
    this.rec = null;
    rec?.abort();
    this.mic?.stop();
    this.mic = null;
  }

  /**
   * `index` identifies one utterance across its interim updates. It can do the same thing only once, but
   * "ghost" that goes on as "ghost return" ends the ghost again.
   */
  private transcript(index: number, text: string, final: boolean): void {
    const words = normalize(text);
    const held = performance.now() < this.pttUntil;
    const skip = held && index === this.pttSkip.index ? this.pttSkip.words : 0;
    const since = index === this.current.index ? this.current.since : performance.now();
    this.current = { index: final ? -1 : index, words: words.length, since };
    if (held && words.length) this.heard = true;
    // A command is not a meme, even if it sounds like one.
    const open = this.settings?.voiceEnabled && this.settings.voicePrivacy === 'open';
    if (open && !held && final && isCall(words)) {
      this.called = { index, until: performance.now() + CALLED_MS, answer: -1 };
      this.host.onCalled();
    }
    const { called } = this;
    const answer =
      open &&
      !held &&
      index !== called.index &&
      (index === called.answer || performance.now() < called.until);
    const command = open && (answer || isCalled(words));
    if (!held && !command && (this.settings?.memesEnabled || this.transcribe))
      this.host.onSpeech(text, `${this.run}.${this.starts}.${index}`, final);
    if (!this.settings?.voiceEnabled) return;
    if (!held && !open) return;
    const spoken = words.slice(skip).join(' ');
    const before = this.handled.get(index);
    // What this utterance itself has started says nothing about what it means.
    const isOn = (i: Intent): boolean => i !== before && this.host.isOn(i);
    const intent = parseCommand(answer ? `hey cloak ${spoken}` : spoken, !held, final, this.known, isOn);
    if (before && (!intent || intent === before || (!final && intent !== opposite(before)))) return;
    // "ghost" while the ghost is on is probably the start of "ghost return".
    if (intent && !final && this.host.isOn(intent)) return;
    if (intent) {
      this.handled.set(index, intent);
      if (answer) called.answer = index;
      called.until = 0;
      if (this.host.onIntent(intent)) this.host.onHeard(describe(intent), true);
    } else if (final && held && spoken) this.host.onHeard(spoken, false);
  }
}
