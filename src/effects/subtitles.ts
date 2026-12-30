import type { EffectPlugin, Picture } from './types';

/** Letters per line, and lines at once. */
const WIDE = 44;
const LINES = 2;
/** Words stay this long after the last one. */
const STAY_MS = 3500;

/** Words into lines that fit, of which the last few are kept. */
export function wrap(text: string, wide = WIDE, most = LINES): string[] {
  const lines = [''];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    // Languages without spaces come as one long word.
    for (const part of word.match(new RegExp(`.{1,${wide}}`, 'gu')) ?? []) {
      const last = lines.at(-1) ?? '';
      if (last && last.length + part.length + 1 > wide) lines.push(part);
      else lines[lines.length - 1] = last ? `${last} ${part}` : part;
    }
  }
  return lines.filter(Boolean).slice(-most);
}

/** What the user is saying: the finished sentences and the one in progress. */
export class Spoken {
  private done = '';
  private current: { key: string; text: string } | null = null;
  private at = -Infinity;

  constructor(private readonly now: () => number = () => performance.now()) {}

  hear(text: string, key: string, final: boolean): void {
    const now = this.now();
    // After a pause the next sentence begins on an empty line.
    if (now - this.at > STAY_MS) this.clear();
    if (this.current && this.current.key !== key) this.finish();
    this.current = { key, text: text.trim() };
    this.at = now;
    if (final) this.finish();
  }
  private finish(): void {
    // No more than can be shown.
    this.done = `${this.done} ${this.current?.text ?? ''}`.trim().slice(-WIDE * LINES * 2);
    this.current = null;
  }

  get text(): string {
    if (this.now() - this.at > STAY_MS) this.clear();
    return `${this.done} ${this.current?.text ?? ''}`.trim();
  }
  clear(): void {
    this.done = '';
    this.current = null;
    this.at = -Infinity;
  }
}

/** Languages that Chrome can translate to on the computer. */
const LANGUAGES = [
  ['', 'What I say'],
  ['en', 'English'],
  ['hi', 'Hindi'],
  ['bn', 'Bengali'],
  ['ta', 'Tamil'],
  ['te', 'Telugu'],
  ['mr', 'Marathi'],
  ['kn', 'Kannada'],
  ['es', 'Spanish'],
  ['fr', 'French'],
  ['de', 'German'],
  ['pt', 'Portuguese'],
  ['ar', 'Arabic'],
  ['ja', 'Japanese'],
  ['ko', 'Korean'],
  ['zh', 'Chinese'],
] as const;

export const CAPTIONS: EffectPlugin = {
  id: 'captions',
  name: 'Captions',
  category: 'overlay',
  models: [],
  shaders: [],
  layer: 'post',
  voice: ['captions', 'caption', 'subtitles'],
  params: {
    translate: { type: 'choice', label: 'Show', options: LANGUAGES, default: '' },
    look: {
      type: 'choice',
      label: 'Style',
      options: [
        ['box', 'Dark box'],
        ['outline', 'Outline'],
        ['bold', 'Big and bold'],
      ],
      default: 'box',
    },
    colour: { type: 'colour', label: 'Colour', default: '#ffffff' },
    size: { type: 'range', label: 'Size', min: 0.6, max: 1.6, step: 0.1, default: 1 },
    place: {
      type: 'choice',
      label: 'Place',
      options: [
        ['bottom', 'Bottom'],
        ['top', 'Top'],
      ],
      default: 'bottom',
    },
  },
  create() {
    let last: Picture | null = null;
    return {
      render(f) {
        // The words are put here by the controller; they are not a setting.
        const lines = wrap(typeof f.params.text === 'string' ? f.params.text : '');
        if (!lines.length) return void (last = null);
        const look = String(f.params.look);
        // The new words are drawn while the old ones still show.
        last =
          f.picture({
            kind: 'caption',
            lines,
            look: look === 'outline' || look === 'bold' ? look : 'box',
            colour: String(f.params.colour),
          }) ?? last;
        if (!last) return;
        const line = 0.062 * Number(f.params.size) * (look === 'bold' ? 1.25 : 1);
        // As many heights of a line as the picture has.
        const high = line * (last.height / CAPTION_LINE);
        const wide = (high * last.width * f.height) / (last.height * f.width);
        const fit = Math.min(1, 0.94 / wide);
        const y = f.params.place === 'top' ? 0.05 + (high * fit) / 2 : 0.95 - (high * fit) / 2;
        f.sprite(last, [0.5, y], high * fit, 0, f.amount);
      },
    };
  },
};
/** Height of one line in the picture that is made for it. */
export const CAPTION_LINE = 62;
