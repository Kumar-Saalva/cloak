/** How often a region must change to be taken for captions, and within what time. */
const CHANGES = 3;
const WITHIN_MS = 4000;
const LOOK_AGAIN_MS = 2000;
/** Captions longer than this have scrolled; only the end matters. */
const MAX_CHARS = 400;

/** Things that are announced politely too, but are not speech. */
const NOT_SPEECH = 'button, input, textarea, select, [role="alert"], [role="status"], [contenteditable]';

export interface CaptionHost {
  /** `restarted`: the text no longer starts as it did, because old lines were removed. */
  onText(text: string, restarted: boolean): void;
  /** Whether captions are being read. */
  onState(found: boolean): void;
}

/**
 * Reads Meet's own captions from the page, which are the most reliable record of what others say. Meet's
 * class names change, so it looks for what captions are: a live region whose text keeps changing. A
 * selector in the settings overrides that. Text is passed on and never kept.
 */
export class CaptionWatcher {
  private observer: MutationObserver | null = null;
  private region: Element | null = null;
  private readonly changes = new Map<Element, number[]>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private before = '';
  private queued = false;

  constructor(private readonly host: CaptionHost) {}

  start(selector: string): void {
    this.stop();
    const look = (): void => {
      if (this.region?.isConnected) return;
      if (this.region) this.adopt(null);
      this.region = null;
      const named = selector ? safeQuery(selector) : null;
      if (named) this.adopt(named);
    };
    this.observer = new MutationObserver((list) => this.changed(list));
    this.observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true });
    this.timer = setInterval(look, LOOK_AGAIN_MS);
    look();
  }

  stop(): void {
    this.observer?.disconnect();
    this.observer = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.changes.clear();
    if (this.region) this.adopt(null);
  }

  private adopt(region: Element | null): void {
    this.region = region;
    this.before = '';
    this.host.onState(region !== null);
    if (region) this.read();
  }

  private changed(list: MutationRecord[]): void {
    const { region } = this;
    if (region) {
      if (list.some((m) => region.contains(m.target))) this.read();
      return;
    }
    const now = performance.now();
    const live = new Set<Element>();
    for (const { target } of list) {
      const el = target instanceof Element ? target : target.parentElement;
      const found = el?.closest(
        '[aria-live="polite"], [aria-live="assertive"], [role="log"], [role="region"][aria-label]',
      );
      if (found && !found.matches(NOT_SPEECH)) live.add(found);
    }
    for (const el of live) {
      const times = [...(this.changes.get(el) ?? []), now].filter((t) => now - t < WITHIN_MS);
      this.changes.set(el, times);
      if (times.length >= CHANGES && speech(el).split(/\s+/).length >= 2) {
        this.changes.clear();
        this.adopt(el);
        return;
      }
    }
  }

  /** Meet changes many nodes per word, so reading waits until they are all done. */
  private read(): void {
    if (this.queued) return;
    this.queued = true;
    setTimeout(() => {
      this.queued = false;
      if (!this.region) return;
      const text = speech(this.region).slice(-MAX_CHARS);
      if (text === this.before) return;
      const start = this.before.slice(0, 12);
      const restarted = start !== '' && !text.startsWith(start);
      this.before = text;
      this.host.onText(text, restarted);
    }, 60);
  }
}

function safeQuery(selector: string): Element | null {
  try {
    return document.querySelector(selector);
  } catch {
    return null;
  }
}

/** The text of a region without its buttons and menus. */
function speech(region: Element): string {
  const parts: string[] = [];
  const walk = document.createTreeWalker(region, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (n) =>
    n instanceof Element && n.matches(`${NOT_SPEECH}, svg, i, style, script`)
      ? NodeFilter.FILTER_REJECT
      : NodeFilter.FILTER_ACCEPT,
  );
  while (walk.nextNode()) if (walk.currentNode instanceof Text) parts.push(walk.currentNode.data);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}
