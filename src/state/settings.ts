import { deleteImage } from '../shared/library';
import type { RuntimeMessage, Settings } from '../shared/types';

export const DEFAULT_SETTINGS: Settings = {
  cameraMode: 'virtual',
  cameraId: null,
  micId: null,
  progressive: true,
  paintWall: true,
  lockExposure: false,
  transition: 'fade',
  fadeMs: 600,
  ghostStrength: 0.6,
  dilatePx: 10,
  featherPx: 4,
  captureDelayS: 3,
  clothColour: '#1f9d4d',
  clothTable: '',
  clothTolerance: 0.08,
  gestureEnabled: true,
  gestures: {
    Victory: 'toggle',
    Thumb_Up: 'on:fireworks',
    Thumb_Down: '',
    ILoveYou: '',
    Heart: 'on:hearts',
    Pointing_Up: 'on:draw',
    Open_Palm: 'erase',
    Closed_Fist: 'on:charge',
  },
  expressionsEnabled: false,
  expressions: { blinks: 'last', mouth: 'on:fire', brow: 'on:surprise', smile: 'on:sparkles' },
  faceCalibration: null,
  nudgeEnabled: false,
  nudgeS: 3,
  avatarId: '',
  effectParams: {},
  favourites: [],
  backdropId: '',
  scenes: [],
  hiddenScenes: [],
  memesEnabled: false,
  memeWho: 'me',
  memeTriggers: [],
  memeCooldownS: 1.5,
  captionSelector: '',
  snapEnabled: false,
  snapSensitivity: 0.5,
  snapTaught: null,
  snapLine: true,
  snapLineId: '',
  snapLineVolume: 0.5,
  readableCards: true,
  voiceEnabled: true,
  voiceLang: 'en-IN',
  voicePrivacy: 'ptt',
  whooshEnabled: true,
  whooshVolume: 0.5,
  voices: {},
  boardVolume: 0.6,
  boardMonitor: true,
  boardDuck: false,
  boardSounds: [],
  remixPictures: [],
  transitionSounds: {},
  onboarded: false,
  hudEnabled: false,
  pillMinimized: false,
  pillPos: null,
};

const KEY = 'settings';

/** Settings of features that are gone. Older settings files still have them. */
export const RETIRED: readonly string[] = ['wakeEnabled', 'wakeModelId', 'voiceAllowCloud'];

export async function loadSettings(): Promise<Settings> {
  const stored = await chrome.storage.local.get(KEY);
  return { ...DEFAULT_SETTINGS, ...(stored[KEY] as Partial<Settings> | undefined) };
}

/**
 * Only the background page writes, because the panel and a Meet tab that save at the same moment would undo
 * each other's change.
 */
export async function saveSettings(patch: Partial<Settings>): Promise<void> {
  const message: RuntimeMessage = { type: 'save', patch };
  await chrome.runtime.sendMessage(message);
}

let saving: Promise<void> = Promise.resolve();
/** For the background page. Changes are written one after the other. */
function change(to: (stored: Partial<Settings>) => Partial<Settings>): Promise<void> {
  const save = async (): Promise<void> => {
    // Only what the user changed is stored, so better defaults reach them in later versions.
    const stored = (await chrome.storage.local.get(KEY))[KEY] as Partial<Settings> | undefined;
    await chrome.storage.local.set({ [KEY]: to(stored ?? {}) });
  };
  return (saving = saving.then(save, save));
}
export const writeSettings = (patch: Partial<Settings>): Promise<void> =>
  change((stored) => ({ ...stored, ...patch }));

/** After an update: forgets what is gone, with the wake word model that the user had added. */
export async function retire(): Promise<void> {
  let model: unknown;
  await change((stored) => {
    ({ wakeModelId: model } = stored as { wakeModelId?: unknown });
    return Object.fromEntries(Object.entries(stored).filter(([key]) => !RETIRED.includes(key)));
  });
  if (typeof model === 'string' && model) await deleteImage(model);
}

export function onSettings(listener: (s: Settings) => void): void {
  chrome.storage.onChanged.addListener((changes, area) => {
    const change = changes[KEY];
    if (area === 'local' && change)
      listener({ ...DEFAULT_SETTINGS, ...(change.newValue as Partial<Settings> | undefined) });
  });
}
