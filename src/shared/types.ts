import type { SoundName } from '../audio/sounds';
import type { VoiceName, VoiceParams } from '../audio/voices';
import type { Params } from '../effects/types';
import type { Who } from '../memes/engine';
import type { MemeTrigger } from '../memes/match';
import type { LessonState, SnapWeights } from './snap-lesson';
import type { MaskImage } from './ml-protocol';
import type { Calibration, ExpressionName } from '../triggers/expressions';
import type { SwitchKey } from './switches';
import type { OwnPicture } from '../effects/pixel-remix/look';

export type CameraMode = 'virtual' | 'transparent';
export type Mode =
  | 'none'
  | 'full'
  | 'ghost'
  | 'predator'
  /** Only the head stays visible. */
  | 'head'
  | 'headless'
  | 'hands'
  | 'clothes'
  /** Whatever has the chosen cloth colour disappears; needs no ML. */
  | 'chroma'
  | 'teleport';
export type TransitionName = 'fade' | 'shimmer' | 'dust' | 'sparkle' | 'glitch' | 'teleport' | 'portal';
export type VoiceLang = 'en-IN' | 'en-US' | 'hi-IN';

/** The hand signs that can be given a job. All but Heart come from the gesture model. */
export type GestureName =
  'Victory' | 'Thumb_Up' | 'Thumb_Down' | 'ILoveYou' | 'Pointing_Up' | 'Open_Palm' | 'Closed_Fist' | 'Heart';

/** A saved combination, started by name. */
export interface Scene {
  name: string;
  /** In a few words, for the panel. */
  about?: string;
  mode: Mode;
  effects: { id: string; params: Params }[];
}

export interface Settings {
  cameraMode: CameraMode;
  /** Real devices behind "Cloak Camera" / "Cloak Mic". Ids are salted per origin, so these are Meet's. */
  cameraId: string | null;
  micId: string | null;
  /** Learn the room from the video, so vanishing works without a photo of it. */
  progressive: boolean;
  /** Without a photo of the room, a model paints the part that is never seen. */
  paintWall: boolean;
  /** Ask the camera to stop adjusting itself. Few webcams support it. */
  lockExposure: boolean;
  transition: Exclude<TransitionName, 'teleport' | 'portal'>;
  fadeMs: number;
  ghostStrength: number;
  /** Mask growth and edge softness, in pixels of a 720p frame. */
  dilatePx: number;
  featherPx: number;
  captureDelayS: number;
  /** The magic cloth's colour as #rrggbb, and how generously to match it (0..1). */
  clothColour: string;
  /** What a scan learned about the cloth (cloth.ts); empty = go by the colour alone. */
  clothTable: string;
  clothTolerance: number;
  gestureEnabled: boolean;
  /** What each hand sign does: an intent, or empty for nothing. */
  gestures: Record<GestureName, Intent | ''>;
  /** Movements of the face as commands. Off unless the user wants it. */
  expressionsEnabled: boolean;
  expressions: Record<ExpressionName, Intent | ''>;
  /** How far this user's face moves; null = typical values. */
  faceCalibration: Calibration | null;
  /** Tell the user, and only them, when their eyes have been closed for so many seconds. */
  nudgeEnabled: boolean;
  nudgeS: number;
  /** The user's own .vrm file, in the library; empty = none. */
  avatarId: string;
  /** Only what differs from the effects' own defaults. */
  effectParams: Record<string, Params>;
  /** The picture or video behind the user, in the extension's library; empty = none chosen. */
  backdropId: string;
  /** The user's own. Cloak's are in state/scenes.ts, and `hiddenScenes` names those that were deleted. */
  scenes: Scene[];
  hiddenScenes: string[];
  memesEnabled: boolean;
  /** Whose words set off memes. */
  memeWho: 'me' | 'call';
  memeTriggers: MemeTrigger[];
  memeCooldownS: number;
  /** Overrides how Meet's captions are found; empty = automatic. */
  captionSelector: string;
  snapEnabled: boolean;
  /** 0..1; higher finds more snaps, and more sounds like them. */
  snapSensitivity: number;
  /** What Cloak learned about the user's own snap: numbers, never sound. */
  snapTaught: SnapWeights | null;
  /** Say a line when a finger snap makes the user vanish. */
  snapLine: boolean;
  /** The user's own sound for it, in the library; empty = Cloak's. */
  snapLineId: string;
  snapLineVolume: number;
  /** Turn the user's own view the right way round while a card with text is on. */
  readableCards: boolean;
  voiceEnabled: boolean;
  voiceLang: VoiceLang;
  /** ptt: only listen for commands while the key is held, with the outgoing mic silenced. */
  voicePrivacy: 'ptt' | 'open';
  whooshEnabled: boolean;
  whooshVolume: number;
  /** Only what differs from the voices' own defaults. */
  voices: Partial<Record<VoiceName, Partial<VoiceParams>>>;
  /** Ids of the effects that the user put at the top of the panel. */
  favourites: string[];
  boardVolume: number;
  /** Whether the user hears the soundboard too. */
  boardMonitor: boolean;
  /** The soundboard gets softer while the user speaks. */
  boardDuck: boolean;
  /** The user's own sounds, in the library. */
  boardSounds: { id: string; name: string }[];
  /** The user's own pictures for Pixel Remix, in the library. */
  remixPictures: OwnPicture[];
  /** Another sound than the transition's own. */
  transitionSounds: Partial<Record<TransitionName, SoundName | 'none'>>;
  /** The first steps were done, or skipped. */
  onboarded: boolean;
  hudEnabled: boolean;
  pillMinimized: boolean;
  pillPos: { x: number; y: number } | null;
}

export type Intent =
  | 'vanish'
  | 'return'
  | 'toggle'
  | 'capture'
  | 'normal'
  /** Turn to dust, or come back from it. */
  | 'snap'
  | Exclude<Mode, 'none' | 'full'>
  /** Walk into the portal, or back out of it. */
  | 'step'
  /** Wipe the air drawing. */
  | 'erase'
  /** Take back the last line, or the wiping. */
  | 'undo'
  /** The effect or mode used last, on or off. */
  | 'last'
  | `memes:${'on' | 'off' | 'flip'}`
  /** An effect by id. */
  | `${'on' | 'off' | 'flip'}:${string}`
  /** All effects with this tag or of this category. */
  | `stop:${string}`
  | `scene:${string}`
  /** Undo a scene, or a mode, if it is on. */
  | `end:${string}`
  | `leave:${string}`
  /** Change the voice, or 'none' for the own one. */
  | `voice:${VoiceName | 'none'}`
  /** A sound of the soundboard, or 'stop' for silence. */
  | `sound:${string}`
  /** The avatar with this file name. */
  | `avatar:${string}`
  | 'capture:cancel'
  /** An on/off setting: set:key=on */
  | `set:${string}=${'on' | 'off'}`
  /** effect=#rrggbb: also switches it on. */
  | `colour:${string}`;
export type CommandSource = 'voice' | 'gesture' | 'face' | 'snap' | 'hotkey' | 'ui';

export type Command =
  | { type: 'intent'; intent: Intent; source: CommandSource }
  | { type: 'ptt'; down: boolean }
  | { type: 'installVoice' }
  | { type: 'forgetRoom' }
  /** Ten seconds of making faces, to learn how far this one moves. */
  | { type: 'calibrate' }
  /** Five snaps and 20 seconds of other noises, to learn the user's own snap. */
  | { type: 'teachSnap'; on: boolean }
  /** Learn the colours of the cloth held up in the middle of the picture. */
  | { type: 'scanCloth' }
  /** Hear a changed voice before others do. Null stops it. */
  | { type: 'tryVoice'; voice: VoiceName | null }
  /** Text typed in the panel to try the memes. */
  | { type: 'say'; text: string }
  | { type: 'retry' };

export type VoiceState =
  'off' | 'idle' | 'listening' | 'needs-download' | 'downloading' | 'unavailable' | 'error';

export type MicButton = 'open' | 'muted' | 'unknown';

export interface Device {
  id: string;
  label: string;
}

/** Runtime state of one Meet tab, for the pill and the side panel. */
export interface Status {
  cameraActive: boolean;
  micActive: boolean;
  mode: Mode;
  /** learning = no photo, but the room is being pieced together; moved = the photo no longer fits. */
  capture: 'none' | 'learning' | 'moved' | 'countdown' | 'waiting' | 'capturing' | 'ready';
  canHide: boolean;
  /** False while the models load: effects start only after that. */
  loaded: boolean;
  /** True after the watchdog gave up: raw video is being sent. */
  bypassed: boolean;
  /** Something failed while the user is hidden, so others see the last picture for a moment. */
  still: boolean;
  /** 0..1: how much of the room Cloak has seen. Null with a photo, or when nothing is learned. */
  known: number | null;
  fps: number;
  frameMs: number;
  voice: VoiceState;
  voiceDetail: string;
  ptt: boolean;
  /** Ids of the effects that are on, oldest first. */
  effects: string[];
  memes: {
    /** How others are heard: Meet's captions, or else the sound of the call. */
    source: 'off' | 'captions' | 'audio' | 'none';
    last: { name: string; who: Who } | null;
  };
  voiceFx: VoiceName | 'none';
  /** Whether captions show, and if not, why. */
  captions: 'off' | 'on' | 'muted' | 'unknown';

  /** Taking or playing the user's own voice, changed, for the user only. */
  trying: 'record' | 'play' | null;
  /** The screen is shared, or about to be, so Cloak shows nothing on the page. */
  sharing: boolean;
  /** Null when no lesson is going on. */
  lesson: LessonState | null;
  /** Pixel Remix evens out the brightness of the user's clothes. */
  remixHelps?: boolean;
  cameras: Device[];
  mics: Device[];
}

/** Debug overlay. Pictures are small and only made while it is open. */
export interface Hud {
  lines: string[];
  mask: MaskImage | null;
  room: MaskImage | null;
}

export interface Toast {
  text: string;
  level: 'info' | 'warn';
}

/** What was just heard, for the meme test panel. Shown live and never stored. */
export interface Heard {
  words: string[];
  matches: { id: string; from: number; to: number }[];
  who: Who;
  final: boolean;
  /** From the second recogniser, which hears short words better. */
  lone: boolean;
}

/** MAIN-world hook -> ISOLATED bridge. */
export type HookMessage =
  | { type: 'status'; status: Status }
  | { type: 'toast'; toast: Toast }
  | { type: 'countdown'; text: string | null }
  | { type: 'hud'; hud: Hud }
  | { type: 'cloth'; colour: string; table: string }
  | { type: 'calibration'; calibration: Calibration }
  | { type: 'heard'; heard: Heard }
  | { type: 'snapTaught'; weights: SnapWeights }
  | { type: 'memes'; on: boolean }
  /** The picture for Pixel Remix that was chosen by voice. */
  | { type: 'remix'; picture: string }
  | { type: 'switch'; key: SwitchKey; on: boolean }
  /** Press Meet's own raise-hand button. */
  | { type: 'raiseHand'; up: boolean }
  | { type: 'needMl'; restart: boolean };

/** ISOLATED bridge -> MAIN-world hook. An 'ml' message carries the frame's MessagePort. */
export type BridgeMessage =
  | { type: 'settings'; settings: Settings }
  | { type: 'command'; command: Command }
  | { type: 'ml' }
  /** That frame has crashed. */
  | { type: 'mlGone' }
  /** Meet's captions, as they are now. */
  | { type: 'caption'; text: string; restarted: boolean }
  | { type: 'captions'; found: boolean }
  /** Meet's own mute button. */
  | { type: 'micButton'; state: MicButton };

/** Extension-wide runtime messages (background, side panel, bridge). */
export type RuntimeMessage =
  | { type: 'openPanel' }
  /** Change these settings. */
  | { type: 'save'; patch: Partial<Settings> }
  | { type: 'command'; command: Command }
  | { type: 'getStatus' }
  | { type: 'heard'; heard: Heard }
  | { type: 'status'; status: Status };
