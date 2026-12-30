import type { Command, Settings, Status, Toast } from '../shared/types';
import { VOICES } from '../audio/voices';
import { MODES, percent } from './modes';

const CSS = `
:host { all: initial; position: fixed; inset: 0 auto auto 0; }
* { box-sizing: border-box; font: 500 13px/1.3 "Google Sans", system-ui, sans-serif; }
.pill { position: fixed; z-index: 2147483646; display: flex; align-items: center; gap: 6px; padding: 6px;
  border-radius: 999px; background: #14161bf2; color: #eceef2; box-shadow: 0 4px 20px #0008, 0 0 0 1px #ffffff1a;
  user-select: none; touch-action: none; cursor: grab; }
.dot { width: 10px; height: 10px; margin: 0 2px 0 6px; border-radius: 50%; background: #6b7280; }
.dot[data-s=on] { background: #5eead4; } .dot[data-s=gone] { background: #a78bfa; box-shadow: 0 0 10px #a78bfa; }
.dot[data-s=warn] { background: #fb923c; }
.text { white-space: nowrap; padding-right: 4px; }
button { border: 0; border-radius: 999px; padding: 6px 12px; background: #ffffff17; color: inherit; cursor: pointer; }
button:hover { background: #ffffff2b; } button:focus-visible { outline: 2px solid #a78bfa; outline-offset: 1px; }
button.held { background: #a78bfa; color: #14161b; }
.min .full { display: none; }
:host([data-sharing]) :is(.pill, .toasts, .count) { display: none; }
.toasts { position: fixed; z-index: 2147483647; left: 50%; top: 72px; transform: translateX(-50%);
  display: flex; flex-direction: column; gap: 8px; align-items: center; pointer-events: none; }
.toast { padding: 10px 16px; border-radius: 10px; background: #14161bf2; color: #eceef2; box-shadow: 0 4px 20px #0008; }
.toast.warn { background: #7c2d12; }
.count { position: fixed; inset: 0; z-index: 2147483645; display: grid; place-items: center; pointer-events: none;
  color: #fff; font-size: 160px; font-weight: 700; text-align: center; text-shadow: 0 4px 40px #000c; }
.count.words { font-size: 48px; }
[hidden] { display: none !important; }
`;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text = '',
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = className;
  e.textContent = text;
  return e;
}

function describe(s: Status): [string, string] {
  if (s.ptt) return ['on', 'Listening…'];
  if (s.still) return ['warn', 'Recovering: still picture'];
  if (s.bypassed) return ['warn', 'Paused: normal video'];
  if (!s.cameraActive) return ['off', 'Cloak Camera is off'];
  const fps = `${s.fps} fps`;
  if (!s.loaded) return ['warn', 'Loading: you are visible'];
  const voice = s.voiceFx === 'none' ? '' : ` · ${VOICES[s.voiceFx].name} voice`;
  const extra =
    (s.effects.length ? ` · ${s.effects.length} effect${s.effects.length > 1 ? 's' : ''}` : '') + voice;
  if (s.effects.includes('brb')) return ['gone', `Away card is showing · ${fps}`];
  if (s.mode !== 'none') return ['gone', `${MODES[s.mode].name}${extra} · ${fps}`];
  const room = s.known === null ? 'No room photo' : `Room known: ${percent(s.known)}`;
  return ['on', `${s.capture === 'ready' ? 'Visible' : room}${extra} · ${fps}`];
}

/** Everything Cloak draws on the Meet page. It is page DOM, so it is never part of the video. */
export class Pill {
  private readonly host = el('cloak-ui' as 'div');
  private readonly pill = el('div', 'pill');
  private readonly dot = el('span', 'dot');
  private readonly text = el('span', 'text full');
  private readonly toggle = el('button', 'full', 'Vanish');
  private readonly retry = el('button', '', 'Try again');
  private readonly capture = el('button', 'full', 'Capture room');
  private readonly talk = el('button', 'full', 'Hold to talk');
  private readonly panel = el('button', 'full', 'Panel');
  private readonly shrink = el('button', '', '–');
  private readonly toasts = el('div', 'toasts');
  private readonly count = el('div', 'count');
  private minimized = false;
  /** Where the user wants it. It may have to be elsewhere while the window is small. */
  private wanted: { x: number; y: number } | null = null;

  constructor(
    send: (c: Command) => void,
    private readonly save: (s: Partial<Settings>) => void,
    openPanel: () => void,
  ) {
    const root = this.host.attachShadow({ mode: 'closed' });
    const style = el('style');
    style.textContent = CSS;
    this.count.hidden = true;
    this.toasts.setAttribute('role', 'status');
    this.shrink.setAttribute('aria-label', 'Minimise Cloak');
    this.retry.hidden = true;
    this.pill.append(
      ...[this.dot, this.text, this.retry, this.toggle, this.capture, this.talk, this.panel, this.shrink],
    );
    root.append(style, this.pill, this.toasts, this.count);
    this.place();
    window.addEventListener('resize', () => this.place());
    // Its text changes, and with it its width.
    new ResizeObserver(() => this.place()).observe(this.pill);

    this.retry.onclick = () => send({ type: 'retry' });
    this.toggle.onclick = () => send({ type: 'intent', intent: 'toggle', source: 'ui' });
    this.capture.onclick = () => send({ type: 'intent', intent: 'capture', source: 'ui' });
    this.panel.onclick = openPanel;
    this.shrink.onclick = () => this.save({ pillMinimized: !this.minimized });
    this.talk.onpointerdown = (e) => {
      this.talk.setPointerCapture(e.pointerId);
      send({ type: 'ptt', down: true });
    };
    this.talk.onpointerup = this.talk.onpointercancel = () => send({ type: 'ptt', down: false });
    this.enableDrag();
  }

  /** In the browser's top layer, or it would disappear behind anything that Meet shows in full screen. */
  mount(): void {
    this.host.popover = 'manual';
    const raise = (): void => {
      // Chrome makes everything outside of a full screen element deaf to clicks. A video holds no elements.
      const full = document.fullscreenElement;
      const home = full && !(full instanceof HTMLMediaElement) ? full : document.documentElement;
      home.append(this.host);
      this.host.showPopover();
    };
    raise();
    document.addEventListener('fullscreenchange', raise);
  }

  settings(s: Settings): void {
    this.minimized = s.pillMinimized;
    this.pill.classList.toggle('min', s.pillMinimized);
    this.shrink.textContent = s.pillMinimized ? '+' : '–';
    this.shrink.setAttribute('aria-label', s.pillMinimized ? 'Expand Cloak' : 'Minimise Cloak');
    this.talk.hidden = !s.voiceEnabled;
    this.wanted = s.pillPos;
    this.place();
  }

  status(s: Status): void {
    this.host.toggleAttribute('data-sharing', s.sharing);
    const [state, text] = describe(s);
    this.dot.dataset.s = state;
    this.text.textContent = text;
    this.pill.title = text;
    this.toggle.textContent = s.mode === 'none' ? 'Vanish' : 'Return';
    this.retry.hidden = !s.bypassed;
    this.toggle.hidden = !s.cameraActive || (!s.canHide && s.mode === 'none');
    this.capture.hidden = !s.cameraActive || s.capture === 'ready';
    this.talk.classList.toggle('held', s.ptt);
  }

  toast({ text, level }: Toast): void {
    const t = el('div', `toast ${level}`, text);
    this.toasts.append(t);
    while (this.toasts.childElementCount > 3) this.toasts.firstElementChild?.remove();
    setTimeout(() => t.remove(), level === 'warn' ? 7000 : 2500);
  }

  countdown(text: string | null): void {
    this.count.hidden = text === null;
    this.count.textContent = text;
    this.count.classList.toggle('words', (text?.length ?? 0) > 2);
  }

  /** All of it stays on screen, even if its place was saved on a larger monitor. */
  private place(): { x: number; y: number } {
    const { wanted, pill } = this;
    const x = Math.max(0, Math.min(wanted?.x ?? 16, innerWidth - pill.offsetWidth));
    const y = Math.max(0, Math.min(wanted?.y ?? 16, innerHeight - pill.offsetHeight));
    pill.style.left = `${x}px`;
    pill.style.top = `${y}px`;
    return { x, y };
  }

  private enableDrag(): void {
    let from: { dx: number; dy: number } | null = null;
    let moved = false;
    this.pill.addEventListener('pointerdown', (e) => {
      if (e.target instanceof HTMLButtonElement) return;
      from = { dx: e.clientX - this.pill.offsetLeft, dy: e.clientY - this.pill.offsetTop };
      this.pill.setPointerCapture(e.pointerId);
    });
    this.pill.addEventListener('pointermove', (e) => {
      if (!from) return;
      moved = true;
      this.wanted = { x: e.clientX - from.dx, y: e.clientY - from.dy };
      this.wanted = this.place();
    });
    this.pill.addEventListener('pointerup', () => {
      from = null;
      if (moved) this.save({ pillPos: this.wanted });
      moved = false;
    });
  }
}
