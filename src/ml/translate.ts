/** Chrome's own translator, which runs on this computer. TypeScript does not know it yet. */
interface TranslatorClass {
  availability(o: Pair): Promise<'unavailable' | 'downloadable' | 'downloading' | 'available'>;
  create(o: Pair): Promise<{ translate(text: string): Promise<string>; destroy(): void }>;
}
interface Pair {
  sourceLanguage: string;
  targetLanguage: string;
}
export const translatorOf = (w: object = globalThis): TranslatorClass | null =>
  ((w as Record<string, unknown>).Translator as TranslatorClass | undefined) ?? null;

export interface TranslateEvents {
  onText(text: string): void;
  onProblem(text: string): void;
}

/** Translates the newest words, one request at a time. Words that were overtaken meanwhile are skipped. */
export class LiveTranslation {
  private pair = '';
  private engine: Awaited<ReturnType<TranslatorClass['create']>> | null = null;
  private waiting: string | null = null;
  private busy = false;

  constructor(private readonly events: TranslateEvents) {}

  get ready(): boolean {
    return this.engine !== null;
  }

  /** Empty `to`, or the same language, means no translation. Returns whether there is one. */
  configure(from: string, to: string): boolean {
    const pair = to && to !== from ? `${from} ${to}` : '';
    if (pair !== this.pair) {
      this.engine?.destroy();
      this.engine = null;
      this.pair = pair;
      this.waiting = null;
      if (pair) void this.load(pair, from, to);
    }
    return pair !== '';
  }

  private async load(pair: string, sourceLanguage: string, targetLanguage: string): Promise<void> {
    const Translator = translatorOf();
    const languages = { sourceLanguage, targetLanguage };
    const state = await Translator?.availability(languages).catch(() => 'unavailable' as const);
    if (pair !== this.pair) return;
    if (!Translator || !state || state === 'unavailable')
      return this.events.onProblem(
        'This Chrome cannot translate to that language. Captions show what you say.',
      );
    if (state !== 'available')
      this.events.onProblem('Chrome downloads this language once. Click anywhere in Meet to allow it.');
    // Chrome starts a download only after a click or key press in the page.
    if (state !== 'available' && !navigator.userActivation.isActive)
      await new Promise((r) => window.addEventListener('pointerdown', r, { once: true, capture: true }));
    if (pair !== this.pair) return;
    try {
      const engine = await Translator.create(languages);
      if (pair !== this.pair) return engine.destroy();
      this.engine = engine;
      void this.next();
    } catch (e) {
      if (pair === this.pair) this.events.onProblem(`The translation could not start: ${String(e)}`);
    }
  }

  translate(text: string): void {
    this.waiting = text;
    void this.next();
  }
  /** Forgets what is still to be translated. */
  clear(): void {
    this.waiting = null;
  }

  private async next(): Promise<void> {
    const { engine, waiting } = this;
    if (this.busy || !engine || waiting === null) return;
    this.busy = true;
    this.waiting = null;
    try {
      const text = await engine.translate(waiting);
      if (engine === this.engine) this.events.onText(text);
    } catch {
      // One lost line; the next words try again.
    }
    this.busy = false;
    void this.next();
  }
}
