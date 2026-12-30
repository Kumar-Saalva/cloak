import { CaptionWatcher } from '../src/memes/captions';
import { choosing, pick } from '../src/effects/pixel-remix/choose';
import { pageChannel } from '../src/shared/channel';
import { ML_ALIVE, ML_CONNECT } from '../src/shared/ml-protocol';
import { isSwitch } from '../src/shared/switches';
import type { Command, HookMessage, MicButton, RuntimeMessage, Status } from '../src/shared/types';
import { loadSettings, onSettings, saveSettings } from '../src/state/settings';
import { TYPICAL } from '../src/triggers/expressions';
import { HoldKey } from '../src/triggers/hold-key';
import { HudView } from '../src/ui/hud';
import { Pill } from '../src/ui/pill';

const HAND_ICONS = ['back_hand', 'front_hand', 'pan_tool'];

/** ISOLATED world: the link between the page hook and the rest of the extension. */
export default defineContentScript({
  matches: ['https://meet.google.com/*'],
  runAt: 'document_start',
  main() {
    let status: Status | null = null;
    let mounted = false;
    let hudOn = false;
    const hudShown = (): boolean => hudOn && !status?.sharing;
    const hud = new HudView();
    let frame: HTMLIFrameElement | null = null;
    let alivePort: chrome.runtime.Port | null = null;
    /** Only the frame that was opened here gets to know it. */
    let secret = '';

    const alive = (): boolean => {
      try {
        return Boolean(chrome.runtime.id);
      } catch {
        return false;
      }
    };
    const command = (c: Command): void => toHook({ type: 'command', command: c });
    const pill = new Pill(
      command,
      (s) => {
        if (alive()) void saveSettings(s);
      },
      () => {
        if (alive()) chrome.runtime.sendMessage({ type: 'openPanel' }).catch(() => undefined);
      },
    );

    const toHook = pageChannel<HookMessage>('bridge', (m) => {
      switch (m.type) {
        case 'status':
          status = m.status;
          // Stay off pages that use no camera, such as Meet's landing page.
          if (!mounted && (m.status.cameraActive || m.status.micActive)) {
            mounted = true;
            pill.mount();
          }
          pill.status(m.status);
          hud.show(hudShown());
          watchMic(m.status.captions !== 'off');
          // Rejects when no panel is open, which is the normal case.
          if (alive()) chrome.runtime.sendMessage({ type: 'status', status }).catch(() => undefined);
          break;
        case 'toast':
          pill.toast(m.toast);
          break;
        case 'countdown':
          pill.countdown(m.text);
          break;
        case 'cloth':
          // The page could send this too, so only what a scan can produce passes.
          if (alive() && /^#[0-9a-f]{6}$/.test(m.colour) && /^[A-Za-z0-9+/=]{0,20000}$/.test(m.table))
            void saveSettings({ clothColour: m.colour, clothTable: m.table });
          break;
        case 'calibration': {
          const all = Object.entries(m.calibration);
          const sound = all.every(
            ([name, v]) => name in TYPICAL && v.length === 2 && v.every((x) => x >= 0 && x <= 1),
          );
          if (alive() && sound && all.length === Object.keys(TYPICAL).length)
            void saveSettings({ faceCalibration: m.calibration });
          break;
        }
        case 'hud':
          // One may still be on its way after the overlay was closed.
          if (hudShown()) hud.update(m.hud);
          break;
        case 'heard':
          if (alive()) chrome.runtime.sendMessage({ type: 'heard', heard: m.heard }).catch(() => undefined);
          break;
        case 'snapTaught': {
          const { base, labels, shape, bias } = m.weights;
          const all = [base, bias, ...labels, ...shape];
          if (alive() && all.length < 1000 && all.every((x) => Number.isFinite(x)))
            void saveSettings({ snapTaught: { base, labels, shape, bias } });
          break;
        }
        case 'memes':
          if (alive()) void saveSettings({ memesEnabled: m.on });
          pill.toast({ text: m.on ? 'Memes are on' : 'Memes are off', level: 'info' });
          break;
        case 'switch':
          if (alive() && isSwitch(m.key)) void saveSettings({ [m.key]: m.on === true });
          break;
        case 'remix':
          if (alive())
            void loadSettings().then((s) => {
              if (pick(m.picture, s)) void saveSettings(choosing(m.picture, s));
            });
          break;
        case 'raiseHand':
          raiseHand();
          break;
        case 'needMl':
          if (m.restart) {
            alivePort = null;
            frame?.remove();
          }
          if (alive()) openMl();
          break;
      }
    });

    // The page can open Cloak's frame too, and would get the room photo from it. So the frame asks here
    // whether it was really this script that spoke to it: the page cannot use extension messages.
    chrome.runtime.onConnect.addListener((port) => {
      if (port.name !== ML_ALIVE) return;
      port.onMessage.addListener((told: unknown) => {
        if (!secret || told !== secret) return port.disconnect();
        secret = '';
        alivePort = port;
        port.postMessage(true);
      });
      // Only the end of the present frame is news.
      port.onDisconnect.addListener(() => {
        if (alivePort !== port) return;
        alivePort = null;
        toHook({ type: 'mlGone' });
      });
    });

    function openMl(): void {
      const f = document.createElement('iframe');
      frame = f;
      f.src = chrome.runtime.getURL('/ml-frame.html');
      f.title = 'Cloak';
      f.setAttribute('aria-hidden', 'true');
      f.tabIndex = -1;
      // Not display:none, so the browser has no reason to suspend it.
      f.style.cssText =
        'position:fixed;left:0;bottom:0;width:1px;height:1px;opacity:0;border:0;pointer-events:none';
      f.addEventListener('load', () => {
        const { port1, port2 } = new MessageChannel();
        secret = crypto.randomUUID();
        f.contentWindow?.postMessage({ type: ML_CONNECT, secret }, new URL(f.src).origin, [port1]);
        toHook({ type: 'ml' }, [port2]);
      });
      document.documentElement.append(f);
    }

    /**
     * Meet's own button, found by its label, or in other languages by its icon: a letter font whose text is
     * the icon's English name. Does nothing when there is none, or it is already pressed.
     */
    function raiseHand(): void {
      const buttons = [...document.querySelectorAll<HTMLElement>('button, [role="button"]')];
      const icon = (b: HTMLElement): boolean =>
        [...b.querySelectorAll('i, span')].some((e) => HAND_ICONS.includes(e.textContent.trim()));
      const raise =
        buttons.find((b) => /^raise (your )?hand/i.test(b.getAttribute('aria-label') ?? '')) ??
        buttons.find(icon);
      if (raise && raise.getAttribute('aria-pressed') !== 'true') raise.click();
    }

    /**
     * Captions must stop while the user is muted. Meet marks its microphone and camera buttons with this
     * attribute in every language; the microphone comes first.
     */
    function micButton(): MicButton {
      const buttons = [
        ...document.querySelectorAll<HTMLElement>('button[data-is-muted], [role="button"][data-is-muted]'),
      ];
      const mic = buttons.find((b) => /\bmi[ck]/i.test(b.getAttribute('aria-label') ?? '')) ?? buttons[0];
      return mic ? (mic.dataset.isMuted === 'true' ? 'muted' : 'open') : 'unknown';
    }
    let micWatch: { timer: ReturnType<typeof setInterval>; last: MicButton | null } | null = null;
    function watchMic(on: boolean): void {
      if (on === (micWatch !== null)) return;
      if (micWatch) clearInterval(micWatch.timer);
      micWatch = null;
      if (!on) return;
      const look = (): void => {
        const state = micButton();
        if (!micWatch || state === micWatch.last) return;
        micWatch.last = state;
        toHook({ type: 'micButton', state });
      };
      micWatch = { timer: setInterval(look, 150), last: null };
      look();
    }

    const captions = new CaptionWatcher({
      onText: (text, restarted) => toHook({ type: 'caption', text, restarted }),
      onState: (found) => toHook({ type: 'captions', found }),
    });
    /** What the watcher runs with; null = it is off. */
    let watching: string | null = null;
    let memesOn = false;

    const apply = (settings: Awaited<ReturnType<typeof loadSettings>>): void => {
      pill.settings(settings);
      hudOn = settings.hudEnabled;
      hud.show(hudShown());
      memesOn = settings.memesEnabled;
      const wanted = memesOn && settings.memeWho === 'call' ? settings.captionSelector : null;
      if (wanted !== watching) {
        watching = wanted;
        if (wanted === null) captions.stop();
        else captions.start(wanted);
      }
      toHook({ type: 'settings', settings });
    };
    void loadSettings().then(apply);
    onSettings(apply);

    // --- Push-to-talk ---
    const talk = new HoldKey({
      onHold: (down) => command({ type: 'ptt', down }),
      hasKeyboard: () => document.hasFocus() && document.activeElement?.tagName !== 'IFRAME',
    });
    // Chrome swallows a registered shortcut, so seeing Alt+V here means that it was not registered. The
    // debug overlay has no registered shortcut, because Chrome allows only four.
    window.addEventListener(
      'keydown',
      (e) => {
        if (!e.altKey || e.ctrlKey || e.repeat || !mounted) return;
        if (e.shiftKey) {
          if (e.code === 'KeyM') command({ type: 'intent', intent: 'memes:flip', source: 'hotkey' });
          return;
        }
        if (e.code === 'KeyV') talk.press();
        if (e.code === 'KeyH' && alive()) void saveSettings({ hudEnabled: !hudOn });
      },
      true,
    );
    window.addEventListener('keyup', () => talk.keyUp(), true);
    for (const type of ['pointermove', 'pointerdown', 'wheel'] as const)
      window.addEventListener(type, (e) => talk.modifiers(e), { capture: true, passive: true });
    window.addEventListener('blur', () => talk.away());

    chrome.runtime.onMessage.addListener((m: RuntimeMessage, _sender, reply) => {
      if (m.type === 'getStatus') reply(status);
      if (m.type !== 'command') return;
      if (m.command.type === 'ptt') {
        if (m.command.down) talk.press();
        else talk.release();
      } else command(m.command);
    });

    // Updating the extension orphans this script; only a reload brings the new version in.
    const watch = setInterval(() => {
      if (alive()) return;
      clearInterval(watch);
      if (mounted) pill.toast({ text: 'Cloak was updated. Refresh this Meet tab to apply.', level: 'warn' });
    }, 3000);
  },
});
