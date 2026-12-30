import { LINE_RATE } from '../audio/line';
import { Instrument } from '../audio/instrument';
import type { MicPipeline } from '../audio/mic-pipeline';
import { isSound, type SoundName } from '../audio/sounds';
import { isVoice, voiceParams, VOICES, type VoiceName } from '../audio/voices';
import { byId, withDefaults } from '../effects';
import type { Active } from '../effects/runner';
import { OWN } from '../effects/avatar';
import { pick } from '../effects/pixel-remix/choose';
import { Exit } from '../effects/pixel-remix/exit';
import { linkRemix, type News } from '../effects/pixel-remix/link';
import { Spoken } from '../effects/subtitles';
import { Drawing, type PenStyle } from '../effects/drawing';
import { isHeart } from '../effects/hands';
import type { SeenHand } from '../effects/pen';
import { raisedHand } from '../effects/gestures';
import type { Params, PosePoint } from '../effects/types';
import type { Plate } from '../gl/room';
import { CallAudio } from '../memes/call-audio';
import { MemeEngine, type Who } from '../memes/engine';
import type { MemeTrigger } from '../memes/match';
import { MemeStage } from '../memes/stage';
import { MlClient } from '../ml/client';
import { LiveTranslation } from '../ml/translate';
import type { Expressions, GestureHit, Mask, Point } from '../shared/ml-protocol';
import type {
  BridgeMessage,
  Command,
  CommandSource,
  Device,
  GestureName,
  HookMessage,
  Intent,
  Hud,
  MicButton,
  Mode,
  Scene,
  Settings,
  Status,
  TransitionName,
  VoiceState,
} from '../shared/types';
import { isSwitch } from '../shared/switches';
import { allScenes } from '../state/scenes';
import { DEFAULT_SETTINGS } from '../state/settings';
import {
  calibrated,
  CalibrationRun,
  ExpressionWatcher,
  Nudge,
  TYPICAL,
  type Channel,
  type ExpressionName,
} from '../triggers/expressions';
import { GestureHold } from '../triggers/gesture-hold';
import { CommandRouter } from '../triggers/router';
import { afterSaid, LoneMic } from '../triggers/lone-words';
import { describe, isCalled, normalize } from '../triggers/parser';
import { bias as GENERAL_BASE } from '../ml/snap-weights.json';
import { LESSON_AT, SnapListener } from '../triggers/snap';
import { SnapTeacher } from '../triggers/snap-teacher';
import { LONE_HINT, VoiceControl } from '../triggers/voice';
import { MODES } from '../ui/modes';
import { HELD } from '../ui/params';
import { packTable, tableFromScan, TOO_ALIKE } from './cloth';
import { EffectSet } from './effect-set';
import { RoomCapture } from './room-capture';
import { SelfView } from './self-view';
import type { PipelineHost, VideoPipeline } from './video-pipeline';
import { Retries } from './watchdog';

const STATUS_MS = 500;
/** The mic stays closed briefly after push-to-talk so the end of the command does not leak. */
const PTT_REOPEN_MS = 300;
/** A fist or an open hand is also a normal way to hold one's hands, so these must be held longer. */
const HOLD_MS: Partial<Record<GestureName, number>> = { Closed_Fist: 1000, Open_Palm: 800, Thumb_Up: 700 };
/** More models than this at once is more than integrated graphics can carry. */
const MAX_MODELS = 3;
/** The line after a snap starts once the snap and the first rush of dust are over. */
const LINE_WAIT_S = 0.35;
const LINE_RETRY_MS = 30_000;
/** The user's own sounds play for up to 6 seconds. */
const SOUND_MS = 6000;
const EXPOSED = 'Cloak failed: others can SEE YOU. Sending your normal video.';
/** Models that crash sooner than this after their start would probably do so again. */
const ML_GOOD_MS = 10_000;
/** For this long after pointing, a curled finger is a pause in writing and not a sign. */
const WRITING_S = 4;
const PAUSES: ReadonlySet<GestureName> = new Set(['Closed_Fist', 'Thumb_Up', 'Thumb_Down']);
/** Far longer than the calibration takes. */
const CALIBRATION_MAX_MS = 25_000;
/** Effects with text to read. */
const CARDS = ['nametag', 'timer', 'brb', 'captions'];
const NO_CLOAK_MIC = 'Pick "Cloak Mic" in Meet › Settings › Audio first';
const MOVES: Record<Channel, string> = {
  blink: 'closing your eyes',
  jaw: 'your open mouth',
  brow: 'your eyebrows',
  smile: 'your smile',
};

/** Everything Cloak knows in one Meet tab: settings, mode, room photo and live pipelines. */
export class Controller implements PipelineHost {
  settings: Settings = DEFAULT_SETTINGS;
  mode: Mode = 'none';
  transition: TransitionName = 'fade';
  plate: Plate | null = null;
  readonly ml = new MlClient();
  /** Resolves when the bridge has delivered the user's settings. */
  readonly settingsReady: Promise<void>;
  cameras: Device[] = [];
  mics: Device[] = [];
  /** Uses the browser's own getUserMedia; set by the hook. `raw` = without any clean-up of the sound. */
  openMic: (raw?: boolean) => Promise<MediaStreamTrack> = () =>
    Promise.reject(new Error('hook not installed'));

  /** The microphone that Meet opened last. Unless one is chosen in Cloak, commands come from it too. */
  meetMic = '';
  useMic(id: string): void {
    if (id === this.meetMic) return;
    this.meetMic = id;
    if (this.settings.micId) return;
    this.voice.micChanged();
    this.loneVoice.micChanged();
    this.snap.restart();
  }

  private readonly video = new Set<VideoPipeline>();
  private readonly mic = new Set<MicPipeline>();
  private readonly router = new CommandRouter((intent, source) => this.act(intent, source));
  private readonly selfView = new SelfView();
  /** The line for a snap, once it is loaded, and which sound it is. */
  private line: { sound: string; samples: Float32Array<ArrayBuffer> | null } | null = null;
  private lineTold = '';
  private readonly effectSet = new EffectSet();
  /** Kept here, so that it outlives the camera. */
  readonly drawing = new Drawing(
    () => this.turnOwnView(),
    ({ middle, radius }) => {
      const x = middle.x / this.aspect + 0.5;
      this.startEffect('portal', { x, y: middle.y, size: radius });
    },
  );
  private readonly instrument = new Instrument(() => [...this.mic]);
  readonly strings = this.instrument.strings;
  private stringsHinted = false;
  private aspect = 16 / 9;
  readonly memes = new MemeStage();
  readonly callAudio = new CallAudio();
  private readonly engine = new MemeEngine((t, who) => this.popUp(t, who));
  private lastMeme: Status['memes']['last'] = null;
  private packAsked = false;
  private captionsFound = false;
  private callVoice: VoiceControl | null = null;
  /** Hears words that are said on their own, for memes. */
  private readonly loneMic = new LoneMic(() => this.openMic());
  private readonly loneVoice = new VoiceControl(
    {
      openMic: () => Promise.resolve(this.loneMic.open()),
      onIntent: () => false,
      isOn: () => false,
      onHeard: () => undefined,
      onCalled: () => undefined,
      onSpeech: (text, key, final) => {
        const word = afterSaid(text);
        if (word && this.loneMic.short && !this.voice.expecting && !isCalled(normalize(word)))
          this.hear(word, 'me', key, final, false, true);
      },
      onState: () => undefined,
    },
    LONE_HINT,
  );
  private callSpeech = false;
  private raised = false;
  private readonly holds = new Map<GestureName, GestureHold>();
  /** Effects that last as long as the hand sign that started them. */
  private readonly heldBy = new Map<GestureName, string>();
  private readonly voice: VoiceControl;
  private readonly snap = new SnapListener({
    openMic: () => this.openMic(true),
    judge: async (samples, rate, timeout) => {
      const ask = { samples, rate, taught: this.settings.snapTaught };
      const answer = await this.ml.request('snap', { ask }, [samples.buffer], timeout);
      if ('score' in answer) return answer;
      throw new Error('not a score');
    },
    sensitivity: () => this.settings.snapSensitivity,
    // Weights from before an update are not used any more.
    taught: () => this.settings.snapTaught?.base === GENERAL_BASE,
    lesson: () => (this.teacher.busy ? (sound) => this.teacher.hear(sound) : null),
    onSnap: () => this.router.dispatch('snap', 'snap'),
    onError: (e) => {
      this.teacher.fail('The microphone did not open.');
      this.toast(`Finger snaps are not working: ${String(e)}`, 'warn');
    },
  });
  private readonly teacher = new SnapTeacher({
    onChange: () => this.report(),
    learn: async (snaps, noises) => {
      const answer = await this.ml.request('snap', { ask: { snaps, noises, at: LESSON_AT } }, [], 20_000);
      if ('before' in answer) return answer;
      throw new Error('not a lesson');
    },
    keep: (weights) => this.send({ type: 'snapTaught', weights }),
  });
  /** What the last pipeline worked out about the room, for the next one with the same view. */
  private learned: { key: string; plate: Plate } | null = null;
  /** The photo stopped matching the view, so it must not be loaded again. */
  private moved = false;
  /** Which camera and shape each pipeline shows. */
  private readonly views = new WeakMap<VideoPipeline, string>();
  private hinted = false;
  /** From the button press until the cloth has been looked at. */
  scanning = false;
  wantsCloth = false;
  private withoutCloth: { image: ImageData; mask: Mask } | null = null;
  private primary: VideoPipeline | null = null;
  private plateKey = '';
  private countdown: ReturnType<typeof setInterval> | null = null;
  private capture: RoomCapture | null = null;
  private captureStep: 'waiting' | 'capturing' = 'waiting';
  private voiceState: [VoiceState, string] = ['off', ''];
  private ptt = false;
  private mlRequested = false;
  /** When the models were last started, and what to do if they keep failing. */
  private mlStarted = -Infinity;
  private readonly mlRetries = new Retries();
  private mlTimer: ReturnType<typeof setTimeout> | undefined;
  private markReady: () => void = () => undefined;

  constructor(private readonly send: (m: HookMessage) => void) {
    this.ml.onLost = () => this.restartMl();
    linkRemix(this.ml, (news) => this.remixNews(news));
    this.settingsReady = new Promise((r) => (this.markReady = r));
    this.voice = new VoiceControl({
      openMic: () => this.openMic(),
      onIntent: (intent) => this.router.dispatch(intent, 'voice'),
      isOn: (intent) => this.isOn(intent),
      onHeard: (text, ok) =>
        this.toast(
          ok
            ? `Heard: ${text}`
            : text
              ? `Not a command: "${text}"`
              : 'Heard nothing. Check the mic chosen in Cloak.',
        ),
      onCalled: () => this.toast('Yes? Say what to do, for example “vanish”'),
      onSpeech: (text, key, final) => {
        this.hear(text, 'me', key, final);
        this.caption(text, key, final);
      },
      onState: (state, detail) => {
        const downloaded = this.voiceState[0] === 'downloading' && state === 'listening';
        this.voiceState = [state, detail];
        if (downloaded) this.toast('Voice is ready. Hold Alt+V and say "vanish".');
        // Without the pack Meme Mode would be on and never hear a thing.
        if (state === 'needs-download' && this.settings.memesEnabled && !this.packAsked) {
          this.packAsked = true;
          this.toast('Memes need Chrome’s speech pack. Downloading it: once, about half a minute', 'warn');
          void this.voice.install();
        }
        this.report();
      },
    });
    setInterval(() => {
      if (!this.video.size && !this.mic.size) return;
      // People join and leave, and with them the sound of the call.
      this.listenToCall(true);
      this.report();
    }, STATUS_MS);
  }

  receive(m: BridgeMessage, port: MessagePort | undefined): void {
    if (m.type === 'settings') this.applySettings(m.settings);
    else if (m.type === 'command') this.command(m.command);
    else if (m.type === 'mlGone') {
      this.ml.disconnect();
      this.restartMl();
      this.report();
    } else if (m.type === 'caption') this.hear(m.text, 'call', 'captions', false, m.restarted);
    else if (m.type === 'captions') {
      this.captionsFound = m.found;
      this.listen();
      this.report();
    } else if (m.type === 'micButton') {
      this.micButton = m.state;
      if (this.captionState() !== 'on') this.silenceCaptions();
      this.report();
    } else if (port) void this.connectMl(port);
  }

  private async connectMl(port: MessagePort): Promise<void> {
    try {
      await this.ml.connect(port);
    } catch (e) {
      // Otherwise it has crashed or been replaced, and the next one is on its way.
      if (!String(e).includes('disconnected')) this.toast(`Effects unavailable: ${String(e)}`, 'warn');
      return;
    }
    for (const p of this.video) if (p.bypassed) p.resume(false);
    this.listen();
    await this.loadPlate();
  }

  /** At once, unless the last ones did not live long either. */
  private restartMl(): void {
    clearTimeout(this.mlTimer);
    const now = performance.now();
    const wait = now - this.mlStarted > ML_GOOD_MS ? 0 : this.mlRetries.failed(now);
    this.mlTimer = setTimeout(() => {
      this.mlStarted = performance.now();
      this.mlRetries.resumed(this.mlStarted);
      this.ml.disconnect();
      this.send({ type: 'needMl', restart: true });
    }, wait);
  }

  private applySettings(settings: Settings): void {
    const before = this.settings;
    this.settings = settings;
    this.markReady();
    // Meet re-reads the device list on this event, so "Cloak Camera" appears or disappears.
    if (before.cameraMode !== settings.cameraMode)
      navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
    if (before.lockExposure !== settings.lockExposure) void this.lockExposure(settings.lockExposure);
    if (before.micId !== settings.micId) this.snap.restart();
    // Moving a control in the panel replaces what a voice command or a scene had set.
    for (const id of this.effectSet.ids)
      if (JSON.stringify(before.effectParams[id]) !== JSON.stringify(settings.effectParams[id]))
        this.effectSet.settle(id);
    if (this.voiceFx !== 'none') {
      const [old, now] = [before, settings].map((s) => JSON.stringify(s.voices[this.voiceFx as VoiceName]));
      if (old !== now) this.setVoice(this.voiceFx);
    }
    // Nothing left to hide with.
    if (!this.canHide) this.mode = 'none';
    if (!settings.expressionsEnabled) this.expressions.reset();
    this.engine.configure({ triggers: settings.memeTriggers, cooldownMs: settings.memeCooldownS * 1000 });
    this.listen();
    this.report();
  }

  private async lockExposure(lock: boolean): Promise<void> {
    const done = await Promise.all([...this.video].map((p) => p.lockExposure(lock)));
    if (lock && done.includes(false))
      this.toast('This camera does not let Chrome lock its exposure. Cloak adapts instead.', 'warn');
  }

  /** Microphone triggers run only while Meet uses the camera or mic through Cloak. */
  private listen(): void {
    const live = this.video.size + this.mic.size > 0;
    this.captioning = this.effectSet.has('captions');
    void this.voice.configure(this.settings, live, this.captioning);
    const { memesEnabled } = this.settings;
    void this.loneVoice.configure({ ...this.settings, voiceEnabled: false }, live && memesEnabled);
    if (!live || !memesEnabled) this.loneMic.close();
    const snaps = live && this.settings.snapEnabled && this.ml.ready;
    this.snap.configure(snaps);
    if (!snaps)
      this.teacher.fail('Cloak stopped listening, because the camera or the snaps were switched off.');
    this.listenToCall(live);
    this.loadLine();
  }

  /** Fetched before it is needed, so that it comes right after the snap. */
  private loadLine(): void {
    const { snapEnabled, snapLine, snapLineId: sound } = this.settings;
    if (!snapEnabled || !snapLine || !this.ml.ready || this.line?.sound === sound) return;
    const line: NonNullable<typeof this.line> = { sound, samples: null };
    this.line = line;
    this.ml.request('line', { sound }, [], 10_000).then(
      (samples) => {
        line.samples = samples;
        this.lineTold = '';
      },
      () => {
        if (this.line !== line) return;
        // Tried again later, but said only once.
        setTimeout(() => {
          if (this.line !== line) return;
          this.line = null;
          this.loadLine();
        }, LINE_RETRY_MS);
        if (this.lineTold !== `id ${sound}`)
          this.toast('The sound for your snap could not be loaded. Choose it again in Cloak.', 'warn');
        this.lineTold = `id ${sound}`;
      },
    );
  }

  /** The sound of the call is used only when Meet's captions are not there to be read. */
  private listenToCall(live: boolean): void {
    const { memesEnabled, memeWho } = this.settings;
    const wanted =
      live && memesEnabled && memeWho === 'call' && !this.captionsFound && this.callAudio.available;
    if (!wanted) {
      if (this.callVoice) {
        void this.callVoice.configure(this.settings, false);
        this.callVoice = null;
        this.callAudio.close();
      }
      this.callSpeech = false;
      return;
    }
    if (this.callVoice) return;
    this.callVoice = new VoiceControl({
      openMic: () => Promise.resolve(this.callAudio.open()),
      onIntent: () => false,
      isOn: () => false,
      onHeard: () => undefined,
      onCalled: () => undefined,
      onSpeech: (text, key, final) => this.hear(text, 'call', key, final),
      onState: (state) => {
        this.callSpeech = state === 'listening';
        this.report();
      },
    });
    // Other people's voices never give commands.
    const settings: Settings = { ...this.settings, voiceEnabled: false };
    void this.callVoice.configure(settings, true);
  }

  private hear(text: string, who: Who, key: string, final: boolean, restarted = false, lone = false): void {
    if (!this.settings.memesEnabled || (who === 'call' && this.settings.memeWho !== 'call')) return;
    this.send({
      type: 'heard',
      heard: { ...this.engine.hear(text, who, key, restarted, lone), who, final, lone },
    });
  }

  private popUp(t: MemeTrigger, who: Who): boolean {
    if (!this.video.size || !this.memes.add(t, performance.now() / 1000)) return false;
    if (t.sound) for (const m of this.mic) m.play('pop', true, this.settings.whooshVolume);
    this.lastMeme = { name: t.phrases[0] ?? t.id, who };
    this.report();
    return true;
  }

  private command(c: Command): void {
    switch (c.type) {
      case 'intent':
        this.router.dispatch(c.intent, c.source);
        break;
      case 'ptt':
        this.setPtt(c.down);
        break;
      case 'teachSnap':
        if (!c.on) this.teacher.stop();
        else if (this.snap.open) this.teacher.start();
        else
          this.toast(
            'Cloak is not listening for snaps yet. Turn on your camera in Meet and wait a moment',
            'warn',
          );
        return;
      case 'installVoice':
        void this.voice.install();
        break;
      case 'forgetRoom':
        this.setMode('none');
        this.plate = this.learned = null;
        this.moved = false;
        for (const p of this.video) p.relearn();
        void this.ml.request('clearPlates', {}, [], 5000).catch(() => undefined);
        break;
      case 'scanCloth':
        this.startScan();
        break;
      case 'tryVoice':
        this.tryVoice(c.voice && isVoice(c.voice) ? c.voice : null);
        break;
      case 'calibrate':
        this.startCalibration();
        break;
      case 'say':
        this.hear(c.text, 'me', `typed ${performance.now()}`, true);
        break;
      case 'retry':
        for (const p of this.video) p.resume(true);
        break;
    }
    this.report();
  }

  /** Whether what a command starts is on already, so that a "return" probably follows. */
  private isOn(intent: Intent): boolean {
    const [verb, rest = ''] = intent.split(/:(.*)/s);
    const [id = ''] = rest.split('=');
    switch (verb) {
      case 'on':
      case 'colour':
        return this.effectSet.has(id) || (id === 'remix' && this.effectSet.has('remixhead'));
      case 'avatar':
        return this.effectSet.has('avatar');
      case 'voice':
        return this.voiceFx === rest;
      case 'sound':
        return performance.now() - this.pressedAt < SOUND_MS;
      case 'scene': {
        const scene = this.findScene(rest);
        return (
          scene !== undefined &&
          (scene.mode === 'none' || scene.mode === this.mode) &&
          scene.effects.every((e) => this.effectSet.has(e.id))
        );
      }
      case 'set':
        return isSwitch(id) && this.settings[id];
      case 'memes':
        return rest === 'on' && this.settings.memesEnabled;
      case 'capture':
        return this.countdown !== null || this.capture !== null;
      case 'vanish':
      case 'snap':
        return this.mode === 'full';
      default:
        return intent === this.mode;
    }
  }

  private act(intent: Intent, source: CommandSource): void {
    const [verb, rest = ''] = intent.split(/:(.*)/s);
    if (this.remix(verb, rest)) return;
    switch (verb) {
      case 'on':
        // The expression itself is the condition.
        return this.startEffect(rest, source === 'face' ? { when: 'always' } : {}, source !== 'face');
      case 'off':
        this.effectSet.stop(rest);
        return this.report();
      case 'flip':
        if (!this.effectSet.has(rest)) return this.startEffect(rest);
        this.effectSet.stop(rest);
        return this.report();
      case 'stop':
        this.effectSet.stopAll(rest);
        return this.report();
      case 'colour': {
        const [id = '', colour = ''] = rest.split('=');
        return this.startEffect(id, { colour });
      }
      case 'scene':
        return this.playScene(rest);
      case 'voice':
        return this.setVoice(isVoice(rest) ? rest : 'none');
      case 'sound':
        return this.playSound(rest);
      case 'avatar':
        return this.startEffect('avatar', { who: rest });
      case 'capture':
        if (rest === 'cancel') return this.cancelCapture();
        break;
      case 'end':
        return this.endScene(rest);
      case 'leave':
        if (this.mode === rest) this.setMode('none');
        return;
      case 'set': {
        const [key = '', value] = rest.split('=');
        if (isSwitch(key)) this.send({ type: 'switch', key, on: value === 'on' });
        return;
      }
      case 'memes':
        return this.send({
          type: 'memes',
          on: rest === 'flip' ? !this.settings.memesEnabled : rest === 'on',
        });
    }
    switch (intent as Exclude<Intent, `${string}:${string}`>) {
      case 'vanish':
        return this.setMode('full');
      case 'toggle':
        return this.setMode(this.mode === 'none' ? 'full' : 'none');
      case 'snap':
        return this.snapped(source);
      case 'return':
        return this.setMode('none');
      case 'normal':
        this.effectSet.stopAll();
        this.setMode('none');
        this.setVoice('none');
        for (const m of this.mic) {
          m.stopSounds();
          m.stopNotes();
        }
        return this.report();
      case 'capture':
        return this.startCapture();
      case 'teleport':
        return this.setMode(this.mode === 'teleport' ? 'none' : 'teleport', 'teleport');
      case 'last':
        if (!this.lastUsed) return this.toast('Start an effect once, then blink twice to switch it');
        return this.act(this.lastUsed, 'ui');
      case 'step':
        this.startEffect('portal');
        return this.setMode(this.mode === 'none' ? 'full' : 'none', 'portal');
      case 'erase':
        if (this.effectSet.has('strings')) this.instrument.clear();
        else this.drawing.clear();
        return;
      case 'undo':
        if (this.effectSet.has('strings') && !this.strings.undo()) this.toast('No strings left to take back');
        if (this.effectSet.has('draw') && !this.drawing.undo()) this.toast('Nothing left to undo');
        return;
      default:
        return this.setMode(intent as Mode);
    }
  }

  // --- Effects --------------------------------------------------------------------------------

  private readonly remixExit = new Exit();
  /** Only the head shows until the room is known. */
  private remixWaits = false;
  private remixPlays = 0;
  private remixHelps = false;
  private remixHeard = -Infinity;

  /** What only Pixel Remix does: choose a picture, "again", and end whichever of its two effects is on. */
  private remix(verb: string | undefined, rest: string): boolean {
    if (verb === 'off' && rest === 'remix') this.effectSet.stop('remixhead');
    if (verb !== 'on' || !rest.startsWith('remix=')) return false;
    const what = rest.slice('remix='.length);
    const id = this.effectSet.has('remixhead') ? 'remixhead' : 'remix';
    if (what === 'again') this.startEffect(id, { replay: ++this.remixPlays });
    else {
      const picture = pick(what, this.settings);
      if (!picture) this.toast('That picture is not in the Pixel Remix gallery', 'warn');
      else {
        this.send({ type: 'remix', picture });
        this.startEffect(id, { picture });
      }
    }
    return true;
  }
  private remixNews({ flying, helping }: News): void {
    const now = performance.now();
    // Meet's preview and the call can both show it.
    if (flying && this.settings.whooshEnabled && now - this.remixHeard > 1000) {
      this.remixHeard = now;
      for (const m of this.mic) m.play('fade', true, this.settings.whooshVolume);
    }
    if (helping !== undefined && helping !== this.remixHelps) {
      this.remixHelps = helping;
      this.report();
    }
  }

  get effects(): Active[] {
    const all = this.effectSet.active(this.settings.effectParams);

    for (const e of all) {
      if (e.id === 'timer') e.params.passed = this.effectSet.age('timer');
      if (e.id === 'captions') e.params.text = this.captionText(e.params);
    }
    this.remixExit.extend(
      all,
      this.mode === 'none' && !this.effectSet.has('avatar'),
      this.settings.effectParams.remix?.picture,
    );
    return all;
  }

  /** What a double blink switches. */
  private lastUsed: Intent | null = null;

  private startEffect(id: string, extra: Params = {}, chosen = true): void {
    const plugin = byId(id);
    if (!plugin) return;
    if (!this.primary) return this.toast('Turn on Cloak Camera in Meet first', 'warn');
    if (id === 'remix' && !this.canHide) {
      this.toast('Only your head, until you capture the empty room (Alt+C) for the whole picture');
      this.startEffect('remixhead', extra, chosen);
      this.remixWaits = true;
      return;
    }
    if (plugin.room && !this.canHide)
      return this.toast(`Capture the empty room first, for ${plugin.name}`, 'warn');
    if (id === 'image' && !this.settings.backdropId)
      return this.toast('Choose a picture or video in the Cloak panel first', 'warn');
    if (id === 'nametag' && !this.settings.effectParams.nametag?.name)
      return this.toast('Type your name in the Cloak panel first', 'warn');
    if (id === 'captions' && !this.canCaption()) return;
    if (id === 'avatar' && !extra.who && this.avatarIsOwn && !this.settings.avatarId)
      return this.toast('Choose your .vrm file in the Cloak panel first', 'warn');
    // Asking for the pen again, such as in another colour, goes on with the same drawing.
    if (id === 'draw' && !this.effectSet.has('draw')) this.drawing.restart();
    const freshStrings = id === 'strings' && !this.effectSet.has('strings');
    // Pixel Remix, hiding and the avatar each take the user's place, so only one of them can be on.
    if (plugin.group === 'remix') {
      this.remixWaits = false;
      this.setMode('none');
      this.effectSet.stop('avatar');
    } else if (id === 'avatar') this.effectSet.stopAll('remix');
    this.effectSet.start(id, extra);
    if (freshStrings) this.beginStrings();
    if (chosen && !plugin.seconds) this.lastUsed = `flip:${id}`;
    if (id === 'fire' && chosen && this.settings.effectParams.fire?.when !== 'always')
      this.toast('Open your mouth to breathe fire');
    if (id === 'sparkles' && chosen && this.settings.effectParams.sparkles?.when !== 'always')
      this.toast('Smile to sparkle');
    const models = new Set(this.effectSet.ids.flatMap((e) => byId(e)?.models ?? []));
    // Those that a mode or the hand signs already keep busy.
    if (this.mode !== 'none') models.add('segmenter');
    if (this.settings.gestureEnabled || this.mode === 'hands') models.add('hands');
    const parts = ['head', 'headless', 'clothes'].includes(this.mode) ? 1 : 0;
    if (models.size + parts > MAX_MODELS)
      this.toast('Many effects at once: the picture may get less smooth', 'warn');
    this.report();
  }

  get keepsSigns(): boolean {
    return this.stringParams()?.signs !== false;
  }

  private stringParams(): Params | null {
    const plugin = byId('strings');
    const on = this.effectSet.active(this.settings.effectParams).find((e) => e.id === 'strings');
    return plugin && on ? withDefaults(plugin, on.params) : null;
  }

  private beginStrings(): void {
    const params = this.stringParams();
    if (params) this.instrument.begin(params);
    if (!this.mic.size) this.toast(`Nobody can hear the strings yet. ${NO_CLOAK_MIC}`, 'warn');
    else if (![...this.mic].some((m) => m.running))
      this.toast('Click anywhere in Meet to turn the sound on', 'warn');
    else if (this.micButton === 'muted') this.toast('You are muted, so only you hear the strings', 'warn');
    else if (!this.stringsHinted) {
      this.stringsHinted = true;
      this.toast('For others to hear the strings, turn off noise cancellation in Meet › Settings › Audio');
    }
  }

  // --- Captions ----------------------------------------------------------------------------------

  private captioning = false;
  private micButton: MicButton = 'unknown';
  private readonly spoken = new Spoken();
  private translated = '';
  private readonly translation = new LiveTranslation({
    onText: (text) => (this.translated = text),
    onProblem: (text) => this.toast(text, 'warn'),
  });

  private canCaption(): boolean {
    const [state] = this.voiceState;
    if (state === 'unavailable') {
      this.toast(
        'Captions need speech recognition, which this Chrome does not have for your language',
        'warn',
      );
      return false;
    }
    if (state === 'needs-download') {
      this.toast('Downloading the speech pack: once, about half a minute', 'warn');
      void this.voice.install();
    }
    return true;
  }

  /**
   * Cloak hears the user even while they are muted in Meet, so captions need proof that others hear them too.
   * Without Cloak Mic only Meet's button can tell.
   */
  private captionState(): Status['captions'] {
    if (!this.effectSet.has('captions')) return 'off';
    if (this.micButton === 'muted' || this.ptt) return 'muted';
    const tracks = [...this.mic].map((m) => m.switchedOn);
    if (!tracks.length) return this.micButton === 'open' ? 'on' : 'unknown';
    // Meet uses copies of the sound. If one of them is off and the button cannot be read, better safe.
    const on =
      this.micButton === 'open' ? tracks.some((t) => t !== 'none') : tracks.every((t) => t === 'all');
    return on ? 'on' : 'muted';
  }

  private caption(text: string, key: string, final: boolean): void {
    if (this.captionState() !== 'on') return this.silenceCaptions();
    this.spoken.hear(text, key, final);
    if (this.translation.ready) this.translation.translate(this.spoken.text);
  }

  private silenceCaptions(): void {
    this.spoken.clear();
    this.translation.clear();
    this.translated = '';
  }

  /** Asked for every frame, so muting takes the words away at once. */
  private captionText({ translate = '' }: Params): string {
    if (this.captionState() !== 'on') this.silenceCaptions();
    const { text } = this.spoken;
    const wanted = this.translation.configure(this.voice.language, String(translate));
    if (!text) this.translated = '';
    return wanted && this.translation.ready ? this.translated && text && this.translated : text;
  }

  // --- Voice changer and soundboard --------------------------------------------------------------

  private voiceFx: VoiceName | 'none' = 'none';

  private setVoice(name: VoiceName | 'none'): void {
    if (name !== 'none' && !this.mic.size) return this.toast(NO_CLOAK_MIC, 'warn');
    if (name === 'none' && this.voiceFx === 'none') return;
    this.voiceFx = name;
    for (const m of this.mic) this.changeVoice(m);
    this.report();
  }

  private changeVoice(m: MicPipeline): void {
    const { voiceFx } = this;
    const params = voiceFx === 'none' ? null : voiceParams(voiceFx, this.settings.voices[voiceFx]);
    m.setVoice(voiceFx === 'none' ? null : voiceFx, params).catch((e: unknown) => {
      if (this.voiceFx !== voiceFx || voiceFx === 'none') return;
      this.toast(
        `The ${VOICES[voiceFx].name} voice is not working, so others hear your own: ${String(e)}`,
        'warn',
      );
      this.setVoice('none');
    });
  }

  private trying: Status['trying'] = null;

  /** The user hears their own voice changed; nobody else does. Null stops it. */
  private tryVoice(name: VoiceName | null): void {
    const mic = [...this.mic].at(-1);
    for (const m of this.mic) m.stopTrial();
    if (!name) return;
    if (!mic) return this.toast(NO_CLOAK_MIC, 'warn');
    if (!mic.running) return this.toast('Click anywhere in Meet first, then try again', 'warn');
    const show = (step: Status['trying']): void => {
      this.trying = step;
      this.report();
    };
    mic
      .tryVoice(name, voiceParams(name, this.settings.voices[name]), show)
      .catch((e: unknown) => this.toast(`That did not work: ${String(e)}`, 'warn'))
      .finally(() => {
        if (!mic.onTrial) show(null);
      });
  }

  private readonly ownSounds = new Map<string, Promise<Float32Array<ArrayBuffer>>>();

  private playSound(id: string): void {
    if (id === 'stop') {
      for (const m of this.mic) m.stopSounds();
      return;
    }
    if (!this.mic.size) return this.toast(NO_CLOAK_MIC, 'warn');
    if (isSound(id)) return this.press(id, id);
    if (!this.settings.boardSounds.some((s) => s.id === id)) return;
    let samples = this.ownSounds.get(id);
    if (!samples) {
      samples = this.ml.request('line', { sound: id }, [], 10_000);
      this.ownSounds.set(id, samples);
    }
    samples.then(
      (s) => this.press(id, s),
      () => {
        this.ownSounds.delete(id);
        this.toast('That sound could not be loaded. Add it again in Cloak.', 'warn');
      },
    );
  }

  private pressedAt = -Infinity;
  private press(id: string, sound: SoundName | Float32Array<ArrayBuffer>): void {
    this.pressedAt = performance.now();
    const { boardVolume: volume, boardMonitor, boardDuck: duck } = this.settings;
    // Meet can hold two microphones at once, but the user has only one pair of ears.
    [...this.mic].forEach((m, i) =>
      m.press(id, sound, LINE_RATE, { volume, hear: boardMonitor && !i, duck }),
    );
  }

  // --- Face -----------------------------------------------------------------------------------

  private calibration: { run: CalibrationRun; said: string } | null = null;
  private readonly nudge = new Nudge();
  /** Effects that an expression keeps on. */
  private readonly keptBy = new Map<ExpressionName, string>();
  private readonly expressions = new ExpressionWatcher({
    start: (name) => this.expressed(name),
    end: (name) => {
      const id = this.keptBy.get(name);
      if (id === undefined) return;
      this.keptBy.delete(name);
      this.effectSet.stop(id);
      this.report();
    },
  });

  get watchesFace(): boolean {
    return this.settings.expressionsEnabled || this.settings.nudgeEnabled || this.calibration !== null;
  }

  calibrated(e: Expressions): Expressions {
    return calibrated(e, this.settings.faceCalibration ?? TYPICAL);
  }

  get voiceLevel(): number {
    return this.effectSet.has('avatar') ? Math.max(0, ...[...this.mic].map((m) => m.level)) : 0;
  }

  private get avatarIsOwn(): boolean {
    return this.settings.effectParams.avatar?.who === OWN;
  }

  private readonly gone = new Set<string>();
  onGaveUp(what: string): void {
    if (this.gone.has(what)) return;
    this.gone.add(what);
    this.toast(`${what} stopped working. Reload this tab to get it back.`, 'warn');
  }

  onAvatarProblem(problem: string): void {
    this.toast(`The avatar is not working, so others can SEE YOU: ${problem}`, 'warn');
  }

  onFace(e: Expressions | null): void {
    const now = performance.now();
    if (this.calibration) return this.calibrate(e, now);
    const own = e && this.calibrated(e);
    if (this.settings.expressionsEnabled && own) this.expressions.update(own, now);
    else this.expressions.reset();
    if (!this.settings.nudgeEnabled || !own) this.nudge.reset();
    else if (this.nudge.update(own, now, this.settings.nudgeS))
      this.toast('Your eyes have been closed for a while. Only you can see this.', 'warn');
  }

  private expressed(name: ExpressionName): void {
    const intent = this.settings.expressions[name];
    if (!intent) return;
    const id = /^on:(.*)/.exec(intent)?.[1];
    // The user started it themselves, so it is not up to the expression to end it.
    if (id !== undefined && HELD.includes(id) && this.effectSet.has(id)) return;
    if (!this.router.dispatch(intent, 'face')) return;
    if (id !== undefined && HELD.includes(id)) this.keptBy.set(name, id);
    if (name === 'blinks') this.toast(`Two blinks: ${describe(intent)}`);
  }

  private startCalibration(): void {
    if (!this.primary) return this.toast('Turn on Cloak Camera in Meet first', 'warn');
    if (!this.ml.ready) return this.toast('Still loading, try again in a moment', 'warn');
    if (this.calibration || this.countdown || this.capture) return;
    this.expressions.reset();
    // The clock starts with the first face, since the model may still have to load.
    const calibration = { run: new CalibrationRun(Infinity), said: '' };
    this.calibration = calibration;
    this.send({ type: 'countdown', text: 'Look at the camera' });
    // Nobody came into view, or the camera was closed.
    setTimeout(() => {
      if (this.calibration === calibration) this.endCalibration(false);
    }, CALIBRATION_MAX_MS);
  }

  private calibrate(e: Expressions | null, now: number): void {
    const { calibration } = this;
    if (!calibration) return;
    if (!calibration.said) {
      if (!e) return;
      calibration.run = new CalibrationRun(now);
    }
    if (e) calibration.run.add(e, now);
    const step = calibration.run.step(now);
    if (!step) return this.endCalibration(true);
    if (step.say === calibration.said) return;
    calibration.said = step.say;
    this.send({ type: 'countdown', text: step.say });
  }

  private endCalibration(done: boolean): void {
    if (!this.calibration) return;
    const result = done ? this.calibration.run.result() : null;
    this.calibration = null;
    this.send({ type: 'countdown', text: null });
    if (!result)
      return this.toast('Your face was not in view long enough. Sit in good light and try again.', 'warn');
    const { calibration, missed } = result;
    this.settings = { ...this.settings, faceCalibration: calibration };
    this.send({ type: 'calibration', calibration });
    if (missed.length)
      this.toast(
        `Saved, but ${missed.map((c) => MOVES[c]).join(' and ')} could not be seen well. Try again with more light.`,
        'warn',
      );
    else this.toast('Done: Cloak knows your face now');
  }

  private findScene(name: string): Scene | undefined {
    return allScenes(this.settings).find((s) => s.name.toLowerCase() === name.toLowerCase());
  }

  /** The mode that a scene has set, and the one before it. Null once the user chose another. */
  private sceneMode: { mode: Mode; before: Mode } | null = null;

  /** A scene without a mode must not show somebody who is hidden, so it only undoes that of an earlier scene. */
  private playScene(name: string): void {
    const scene = this.findScene(name);
    if (!scene) return this.toast(`There is no scene called ${name}`, 'warn');
    this.effectSet.stopAll();
    for (const { id, params } of scene.effects) this.startEffect(id, params);
    const before = this.sceneMode?.mode === this.mode ? this.sceneMode.before : this.mode;
    this.setMode(scene.mode === 'none' ? before : scene.mode);
    if (scene.mode !== 'none' && this.mode === scene.mode) this.sceneMode = { mode: scene.mode, before };
    this.report();
  }

  private endScene(name: string): void {
    const scene = this.findScene(name);
    if (!scene) return;
    for (const { id } of scene.effects) this.effectSet.stop(id);
    if (scene.mode !== 'none' && this.mode === scene.mode) this.setMode(this.sceneMode?.before ?? 'none');
    this.report();
  }

  onPose(pose: PosePoint[] | null): void {
    const up = raisedHand(pose);
    const { meet } = this.settings.effectParams.raise ?? {};
    if (!meet || !this.effectSet.has('raise')) return;
    this.raisedFor = up ? this.raisedFor + 1 : 0;
    // About half a second. Lowering is left to the user, since Meet does that by itself too.
    const now = this.raisedFor > 4;
    if (now && !this.raised) this.send({ type: 'raiseHand', up: true });
    this.raised = now;
  }
  private raisedFor = 0;

  get canHide(): boolean {
    return this.plate !== null || this.settings.progressive;
  }

  /** Only a real finger snap that hides the user says the line; the same command by voice or hand does not. */
  private snapped(source: CommandSource): void {
    const hide = this.mode === 'none';
    const { snapLine, snapLineVolume } = this.settings;
    const line = hide && source === 'snap' && snapLine ? this.line?.samples : null;
    // The falling dust stays in the background of the words.
    this.setMode(hide ? 'full' : 'none', 'dust', line ? 0.35 : 1);
    if (line && this.mode !== 'none')
      for (const m of this.mic) m.say(line, LINE_RATE, snapLineVolume, LINE_WAIT_S);
  }

  /** Without a given transition, a return reverses the one that hid the person. */
  private setMode(mode: Mode, transition?: TransitionName, loudness = 1): void {
    this.sceneMode = null;
    // An imported scene or hand sign may name something that does not exist.
    if (mode === this.mode || (mode !== 'none' && !Object.hasOwn(MODES, mode))) return;
    if (mode !== 'none') {
      if (!this.primary) return this.toast('Turn on Cloak Camera in Meet first', 'warn');
      if (!this.canHide) return this.toast('Capture the empty room first', 'warn');
      if (!this.plate && !this.hinted) {
        this.hinted = true;
        this.toast(
          'No room photo: what you cover is guessed until you move. Alt+C captures the room.',
          'warn',
        );
      }
    }
    if (mode !== 'none' && !this.ml.ready)
      this.toast('Cloak is still loading: others can SEE YOU for a few more seconds', 'warn');
    if (mode !== 'none') this.lastUsed = mode === 'full' ? 'toggle' : mode;
    if (mode !== 'none') this.effectSet.stopAll('remix');
    this.transition = transition ?? (mode === 'none' ? this.transition : this.settings.transition);
    this.mode = mode;
    // Whatever was being said about vanishing is over.
    for (const m of this.mic) m.hush();
    if (this.settings.whooshEnabled) this.playTransition(mode !== 'none', loudness);
    this.report();
  }

  /** The transition's own sound runs backwards for a return. One that the user chose never does. */
  private playTransition(vanishing: boolean, loudness: number): void {
    const chosen = this.settings.transitionSounds[this.transition];
    if (chosen === 'none' || (chosen && !isSound(chosen))) return;
    for (const m of this.mic)
      m.play(
        chosen ?? this.transition,
        vanishing || chosen !== undefined,
        this.settings.whooshVolume * loudness,
      );
  }

  private setPtt(down: boolean): void {
    if (down === this.ptt || (down && !this.voiceUsable())) return;
    this.ptt = down;
    this.voice.setPtt(down);
    if (down) {
      for (const m of this.mic) m.setMuted(true);
      if (!this.mic.size)
        this.toast('Others may hear this: pick "Cloak Mic" in Meet to hide commands', 'warn');
    } else
      setTimeout(() => {
        if (!this.ptt) for (const m of this.mic) m.setMuted(false);
      }, PTT_REOPEN_MS);
    this.report();
  }

  /** Holding the key must never do nothing: say what is missing, and fix it where possible. */
  private voiceUsable(): boolean {
    const [state, detail] = this.voiceState;
    switch (state) {
      case 'listening':
        return true;
      case 'idle':
        if (this.video.size + this.mic.size) return true;
        this.toast('Turn on Cloak Camera or Cloak Mic in Meet first', 'warn');
        return false;
      case 'needs-download':
        this.toast('Downloading the speech pack: once, about half a minute', 'warn');
        void this.voice.install();
        return false;
      case 'downloading':
        this.toast('The speech pack is still downloading', 'warn');
        return false;
      case 'off':
        this.toast('Voice commands are switched off in Cloak', 'warn');
        return false;
      case 'unavailable':
      case 'error':
        this.toast(`Voice is not working: ${detail}`, 'warn');
        return false;
    }
  }

  // --- Room capture ---------------------------------------------------------------------------

  get capturing(): boolean {
    return this.capture !== null;
  }

  private startCapture(): void {
    if (!this.primary) return this.toast('Turn on Cloak Camera in Meet first', 'warn');
    if (!this.ml.ready) return this.toast('Still loading, try again in a moment', 'warn');
    if (this.countdown || this.capture) return;
    this.count(this.settings.captureDelayS, '', () => {
      this.captureStep = 'waiting';
      this.capture = new RoomCapture(performance.now());
      this.send({ type: 'countdown', text: 'Stay out of frame' });
    });
  }

  private cancelCapture(): void {
    if (this.scanning || (!this.countdown && !this.capture)) return;
    this.stopCountdown();
    this.capture = null;
    this.send({ type: 'countdown', text: null });
    this.report();
  }

  private count(seconds: number, hint: string, then: () => void): void {
    let left = seconds;
    const show = (): void => this.send({ type: 'countdown', text: `${hint}${left}` });
    show();
    this.countdown = setInterval(() => {
      if (--left > 0) return show();
      this.stopCountdown();
      then();
    }, 1000);
  }

  private startScan(): void {
    if (!this.primary) return this.toast('Turn on Cloak Camera in Meet first', 'warn');
    if (this.countdown || this.capture || this.scanning) return;
    // The cloth itself must be seen.
    this.setMode('none');
    this.scanning = true;
    this.withoutCloth = null;
    this.count(2, 'Keep the cloth out of view: ', () => (this.wantsCloth = true));
  }

  /** First a picture without the cloth, then one with it. */
  onClothFrame(image: ImageData, mask: Mask | null): void {
    if (!this.wantsCloth) return;
    this.wantsCloth = false;
    if (!this.withoutCloth && mask) {
      this.withoutCloth = { image, mask };
      this.count(5, 'Now fill the middle of the picture with the cloth: ', () => (this.wantsCloth = true));
      return;
    }
    this.scanning = false;
    this.send({ type: 'countdown', text: null });
    const { table, alike, colour } = tableFromScan(image, this.withoutCloth);
    this.withoutCloth = null;
    const cloth = { clothColour: colour, clothTable: packTable(table) };
    this.settings = { ...this.settings, ...cloth };
    this.send({ type: 'cloth', colour, table: cloth.clothTable });
    for (const p of this.video) p.forgetCloth(table);
    if (alike > TOO_ALIKE)
      this.toast('This cloth has nearly the same colours as you or your clothes. Try another one.', 'warn');
    else this.toast('Cloth learned. Whatever it covers now disappears.');
    this.setMode('chroma');
  }

  private stopCountdown(): void {
    if (this.countdown) clearInterval(this.countdown);
    this.countdown = null;
  }

  onCaptureFrame(frame: VideoFrame, mask: Mask): void {
    const step = this.capture?.step(frame, mask.coverage, performance.now());
    if (!step) return;
    if (step === 'waiting' || step === 'capturing') {
      this.captureStep = step;
      return;
    }
    this.capture = null;
    this.send({ type: 'countdown', text: null });
    if (step === 'timeout') return this.toast('Someone is still in frame. Room not captured.', 'warn');
    this.plate = step;
    this.moved = false;
    this.ml
      .request('savePlate', { plate: { key: this.plateKey, ...step } }, [], 10_000)
      .then(() => this.toast('Room captured and saved. You can vanish now.'))
      .catch(() => this.toast('The room photo works now but could not be saved', 'warn'));
    this.report();
  }

  /** `missed` is said when there is no photo of this view. */
  private async loadPlate(missed = ''): Promise<void> {
    const key = this.plateKey;
    if (!key || !this.ml.ready || this.plate || this.moved) return;
    const stored = await this.ml.request('loadPlate', { key }, [], 5000).catch(() => null);
    if (key === this.plateKey && !this.plate && !this.moved) {
      // It was lined up with a new view and has gaps, which are filled by learning.
      if (stored?.captured === false && this.settings.progressive) {
        this.moved = true;
        // What the last pipeline knew is newer.
        if (this.learned?.key !== key) {
          this.learned = { key, plate: { ...stored, captured: false } };
          this.share(key, this.learned.plate);
        }
      } else if (stored) this.plate = { ...stored, captured: true };
      else if (missed) this.toast(missed, 'warn');
    }
    this.report();
  }

  // --- Pipelines ------------------------------------------------------------------------------

  addVideo(p: VideoPipeline): void {
    this.video.add(p);
    // Meet can hold a preview and a call track at once; the newest one drives gestures and capture.
    this.primary = p;
    if (!this.mlRequested) {
      this.mlRequested = true;
      this.send({ type: 'needMl', restart: false });
    }
    this.listen();
    this.report();
  }

  addMic(m: MicPipeline): void {
    this.mic.add(m);
    if (this.ptt) m.setMuted(true);
    if (this.voiceFx !== 'none') this.changeVoice(m);
    this.listen();
    this.report();
  }

  removeMic(m: MicPipeline): void {
    this.mic.delete(m);
    this.listen();
    this.report();
  }

  isPrimary(p: VideoPipeline): boolean {
    return p === this.primary;
  }

  onView(p: VideoPipeline, shape: string): Plate | null {
    // A photo fits any resolution with the same shape, but not another camera or crop.
    const camera = p.real.getSettings().deviceId ?? p.real.label;
    const key = `${camera}|${shape}`;
    this.views.set(p, key);
    if (key !== this.plateKey) {
      const why = this.plateKey.startsWith(`${camera}|`) ? 'The picture has another shape' : 'Another camera';
      this.plateKey = key;
      this.moved = false;
      let missed = '';
      if (this.plate) {
        this.plate = null;
        if (this.mode !== 'none' && !this.settings.progressive) {
          this.toast(`${why}: you are visible. Capture the room again.`, 'warn');
          this.mode = 'none';
        } else missed = `${why}, so the room photo does not fit. For a clean result press Alt+C.`;
      }
      void this.loadPlate(missed);
    }
    return this.learned?.key === key ? this.learned.plate : null;
  }

  private viewKey(p: VideoPipeline): string {
    return this.views.get(p) ?? '';
  }

  onLearned(p: VideoPipeline, plate: Plate): void {
    this.learned = { key: this.viewKey(p), plate };
    // Meet opens the new camera before it closes the old one, so its successor is already running.
    for (const other of this.video)
      if (other !== p && this.viewKey(other) === this.learned.key) other.inherit(plate);
  }

  /** Gives what is known of a view to the pipelines that show it. */
  private share(key: string, plate: Plate, from?: VideoPipeline): void {
    for (const p of this.video) if (p !== from && this.viewKey(p) === key) p.adopt(plate);
  }

  onMoved(p: VideoPipeline, room: Plate | null): void {
    if (this.plate) {
      this.plate = null;
      this.moved = true;
      this.toast(
        room
          ? 'The camera or the light changed. Cloak adjusted the room photo. For a cleaner result press Alt+C.'
          : 'The view changed too much for the room photo: recapture the room? (Alt+C)',
        'warn',
      );
    }
    const key = this.viewKey(p);
    // Only what began as a photo is saved. The old one would not fit the next time.
    if (room && this.moved && key === this.plateKey) {
      this.share(key, room, p);
      this.ml.request('savePlate', { plate: { key, ...room } }, [], 10_000).catch(() => undefined);
    }
    this.report();
  }

  onHud(hud: Hud): void {
    this.send({ type: 'hud', hud });
  }

  onEnded(p: VideoPipeline): void {
    this.video.delete(p);
    if (p === this.primary) {
      this.scanning = this.wantsCloth = false;
      this.expressions.reset();
      this.endCalibration(false);
      this.primary = [...this.video].at(-1) ?? null;
      if (!this.primary && (this.countdown || this.capture)) {
        this.stopCountdown();
        this.capture = null;
        this.send({ type: 'countdown', text: null });
      }
    }
    this.listen();
    this.report();
  }

  /** Every answer of the hand model, which is what the pen writes with. */
  onHands(hands: SeenHand[], aspect: number, t: number): void {
    const strings = this.stringParams();
    if (strings) this.instrument.play(hands, aspect, t, strings);
    const plugin = byId('draw');
    const draw = this.effectSet.active(this.settings.effectParams).find((e) => e.id === 'draw');
    if (!plugin || !draw) return;
    this.aspect = aspect;
    const p = withDefaults(plugin, draw.params);
    const style: PenStyle = {
      colour: String(p.colour),
      width: Number(p.pen) / 720,
      bySpeed: p.speed === true,
      pinch: p.pinch === true,
      tidy: p.tidy === true,
      portal: p.portal === true,
      readable: p.readable === true,
    };
    this.drawing.write(hands, aspect, t, style);
  }

  private dropHeld(): void {
    for (const effect of this.heldBy.values()) this.effectSet.stop(effect);
    if (this.heldBy.size) this.report();
    this.heldBy.clear();
  }

  onGestures(hits: GestureHit[], hands: Point[][], aspect: number): void {
    // Playing looks like all of them.
    if (!this.keepsSigns) return this.dropHeld();
    const now = performance.now();
    const writing = this.effectSet.has('draw') && now / 1000 - this.drawing.wroteAt < WRITING_S;
    const signs = isHeart(hands, aspect) ? [{ name: 'Heart', score: 1 }] : hits;
    for (const [name, intent] of Object.entries(this.settings.gestures) as [GestureName, Intent | ''][]) {
      if (!intent) continue;
      let hold = this.holds.get(name);
      if (!hold) this.holds.set(name, (hold = new GestureHold(name, HOLD_MS[name])));
      const fired = hold.update(signs, now);
      const effect = this.heldBy.get(name);
      if (effect && !hold.held) {
        this.effectSet.stop(effect);
        this.heldBy.delete(name);
        this.report();
      }
      if (!fired) continue;
      // Between two strokes the finger is curled, which looks like a fist or a thumb up.
      if (writing && PAUSES.has(name)) continue;
      const id = /^on:(.*)/.exec(intent)?.[1];
      // Already drawing: the finger is the pen.
      if (id === 'draw' && this.effectSet.has('draw')) continue;
      if (
        (intent === 'erase' || intent === 'undo') &&
        !this.effectSet.has('draw') &&
        !this.effectSet.has('strings')
      )
        continue;
      const wasOn = id !== undefined && this.effectSet.has(id);
      if (!this.router.dispatch(intent, 'gesture')) continue;
      // The power of a fist ends when it opens.
      if (id === 'charge' && !wasOn) this.heldBy.set(name, id);
      this.toast(`Hand sign: ${describe(intent)}`);
    }
  }

  onBypass(p: VideoPipeline, reason: string | null): void {
    if (reason !== null) {
      // While hidden, others see a still picture first, and `onCover` tells what comes next.
      if (this.mode === 'none') this.toast('Cloak paused: sending your normal video', 'warn');
      else if (!p.covered) this.toast(EXPOSED, 'warn');
      console.warn('[cloak] bypassed:', reason);
      // A frame that hangs is the likeliest cause, and a new one the only cure. A crash is noticed sooner.
      if (reason.includes('ML') && this.ml.ready) this.restartMl();
    }
    this.report();
  }

  onCover(p: VideoPipeline, state: 'still' | 'visible' | 'hidden'): void {
    if (this.isPrimary(p)) {
      if (state === 'still')
        this.toast('Cloak is recovering. Others see a still picture for up to 3 seconds.', 'warn');
      else if (state === 'visible') this.toast(EXPOSED, 'warn');
      else this.toast('Cloak has recovered. You are hidden again.');
    }
    this.report();
  }

  // --- Reporting ------------------------------------------------------------------------------

  toast(text: string, level: 'info' | 'warn' = 'info'): void {
    this.send({ type: 'toast', toast: { text, level } });
  }

  private captureStatus(): Status['capture'] {
    if (this.countdown) return 'countdown';
    if (this.capture) return this.captureStep;
    if (this.plate) return 'ready';
    if (this.moved) return 'moved';
    return this.settings.progressive ? 'learning' : 'none';
  }

  private memeSource(): Status['memes']['source'] {
    if (!this.settings.memesEnabled || this.settings.memeWho === 'me') return 'off';
    if (this.captionsFound) return 'captions';
    return this.callSpeech ? 'audio' : 'none';
  }

  /**
   * Meet mirrors the user's own view. Cards are easier to read there without it, but drawing needs the
   * mirror: without it, the line would run away from the finger. So do the strings. A drawing that was turned round for
   * others is read like a card.
   */
  private turnOwnView(): void {
    const has = (id: string): boolean => this.effectSet.has(id);
    if (has('strings')) return this.selfView.update(false);
    this.selfView.update(has('draw') ? this.drawing.turned : this.settings.readableCards && CARDS.some(has));
  }

  /** Screens being shared, or being chosen. */
  private shares = 0;
  /** Returns what to call when it ends. */
  shareStarted(): () => void {
    let going = true;
    this.shares++;
    this.report();
    return () => {
      if (!going) return;
      going = false;
      this.shares--;
      this.report();
    };
  }

  report(): void {
    // Captions need the recogniser to listen all the time.
    if (this.captioning !== this.effectSet.has('captions')) {
      this.silenceCaptions();
      this.listen();
    }
    this.turnOwnView();
    if (this.remixWaits && this.canHide && this.effectSet.has('remixhead')) return this.startEffect('remix');
    const p = this.primary;
    const status: Status = {
      cameraActive: this.video.size > 0,
      micActive: this.mic.size > 0,
      mode: this.mode,
      capture: this.captureStatus(),
      canHide: this.canHide,
      loaded: this.ml.ready,
      bypassed: (p?.bypassed && !p.still) ?? false,
      still: p?.still ?? false,
      known: p?.known ?? null,
      fps: Math.round(p?.fps ?? 0),
      frameMs: Math.round(p?.frameMs ?? 0),
      voice: this.voiceState[0],
      voiceDetail: this.voiceState[1],
      ptt: this.ptt,
      effects: this.effectSet.ids,
      memes: { source: this.memeSource(), last: this.lastMeme },
      voiceFx: this.voiceFx,
      captions: this.captionState(),
      sharing: this.shares > 0,
      trying: this.trying,
      lesson: this.teacher.state,
      remixHelps: this.remixHelps,
      cameras: this.cameras,
      mics: this.mics,
    };
    this.send({ type: 'status', status });
  }
}
