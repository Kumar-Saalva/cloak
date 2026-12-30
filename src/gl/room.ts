import type { ColourFit } from '../pipeline/exposure';
import type { Gpu, Target, Textures, Uniforms } from './gpu';
import { CHANGE, FILL, HAZE, LAY, LEARN, LOAD_ROOM, SHOW_ROOM, SOURCE, STREAK } from './shaders';

/** A picture of the empty room. Alpha is how sure Cloak is of each pixel: 255 everywhere if captured. */
export interface Plate {
  width: number;
  height: number;
  rgba: Uint8Array<ArrayBuffer>;
  /** Taken deliberately with nobody in view, rather than pieced together while watching. */
  captured: boolean;
}

/** Nothing known yet. A new one each time, since a new object is what makes Cloak start over. */
export const blankPlate = (): Plate => ({ width: 1, height: 1, rgba: new Uint8Array(4), captured: false });

/**
 * Learning works at full size, so it is the costliest step and does not run every frame. With a photo it
 * only follows slow light changes.
 */
const EVERY = 3;
const TRUSTED_EVERY = 15;
/** Guesses change little from one learning step to the next. */
const GUESS_EVERY = 3;
/** A painted wall appears slowly, since a sudden change would catch the eye. */
const CHANGE_MS = 1500;

/** The room as the GPU knows it: loaded from a photo, learned from the video, or both. */
export class Room {
  private pictures: Target[] = [];
  /** Guesses for what has not been seen, at low resolution. */
  private fills: Target[] = [];
  private sources: Target[] = [];
  private streaks: Target[] = [];
  private source: Plate | null = null;
  private readonly upload: WebGLTexture;
  /** What a model painted where nothing has been seen, as it is shown now. Empty until then. */
  private painted: Target[] = [];
  /** The painting it changes into. */
  private readonly art: WebGLTexture;
  private change: { last: number; end: number } | null = null;
  private tick = 0;

  constructor(private readonly gpu: Gpu) {
    this.upload = gpu.texture();
    this.art = gpu.texture();
    this.wipe();
  }

  /** Texture and uniforms that the ROOM shader chunk needs. */
  textures(): Textures {
    const [current] = this.pictures;
    const [fill] = this.fills;
    const [source] = this.sources;
    const [painted] = this.painted;
    if (!current || !fill || !source || !painted) throw new Error('room not prepared');
    return { plate: current.tex, fill: fill.tex, source: source.tex, painted: painted.tex };
  }

  /** Starts over when given another source. When only the size changes, what was learned is kept. */
  prepare(source: Plate, w: number, h: number): void {
    const { gpu } = this;
    this.fade();
    const [old] = this.pictures;
    const fits = old?.w === w && old.h === h;
    if (this.source === source && fits) return;
    const before = this.pictures;
    if (!fits) this.pictures = gpu.targets([], 2, w, h, gpu.COLOUR, true);
    const [current] = this.pictures;
    if (!current) return;
    // A photo is sharper than a resized copy of it.
    if (old && this.source === source && !source.captured)
      gpu.pass(LAY, current, { picture: old.tex }, { alpha: 1 });
    else {
      this.wipe();
      gpu.upload(this.upload, source.width, source.height, 4, source.rgba);
      gpu.pass(LOAD_ROOM, current, { picture: this.upload }, {});
      gpu.release(this.streaks);
      this.streaks = [];
    }
    if (!fits) gpu.release(before);
    this.source = source;
    gpu.mipmaps(current);
    this.tick = 0;
    this.guess(current);
  }

  /** Changes slowly into this painting, or back to the plain guess. */
  paint(picture: Uint8Array | null, size: number): void {
    const { gpu } = this;
    if (picture) this.painted = gpu.targets(this.painted, 2, size, size, gpu.RGBA8);
    gpu.upload(this.art, picture ? size : 1, picture ? size : 1, 4, picture ?? new Uint8Array(4));
    const now = performance.now();
    this.change = { last: now, end: now + CHANGE_MS };
  }

  /** Another room: what was painted for the last one goes at once. */
  private wipe(): void {
    const { gpu } = this;
    gpu.release(this.painted);
    this.painted = gpu.targets([], 2, 1, 1, gpu.RGBA8);
    this.change = null;
  }

  private fade(): void {
    const { change, gpu } = this;
    const [from, to] = this.painted;
    if (!change || !from || !to) return;
    const now = performance.now();
    const amount = Math.min(1, (now - change.last) / Math.max(1, change.end - change.last));
    gpu.pass(CHANGE, to, { from: from.tex, to: this.art }, { amount });
    this.painted = [to, from];
    this.change = amount < 1 ? { ...change, last: now } : null;
  }

  /** Takes the source picture again the next time. */
  reload(): void {
    this.source = null;
  }

  private guess(from: Target): void {
    const { gpu } = this;
    this.fills = gpu.targets(this.fills, 2, 160, 90, gpu.COLOUR);
    const [fill, raw] = this.fills;
    if (!fill || !raw) return;
    gpu.pass(FILL, raw, { plate: from.tex }, {});
    gpu.pass(HAZE, fill, { picture: raw.tex }, {});
    this.sources = gpu.targets(this.sources, 1, 160, 90, gpu.COLOUR);
    const [source] = this.sources;
    if (source) gpu.pass(SOURCE, source, { plate: from.tex }, {});
  }

  /** `everyFrame`: the caller already looks at only some frames. */
  learn(
    frame: WebGLTexture,
    mask: WebGLTexture,
    region: WebGLTexture,
    shape: WebGLTexture,
    size: [number, number],
    fit: ColourFit,
    everyFrame: boolean,
    frames: number,
    rush: boolean,
    margin: number,
  ): void {
    const { gpu } = this;
    const trusted = this.source?.captured ?? false;
    this.streaks = gpu.targets(this.streaks, 2, size[0], size[1], gpu.RGBA8);
    const [was, streak] = this.streaks;
    const [old, next] = this.pictures;
    if (!was || !streak || !old || !next) return;
    gpu.pass(
      STREAK,
      streak,
      { mask, region, previous: was.tex, frame, shape },
      { ...uniforms(fit), rush: rush ? 1 : 0, trusted: trusted ? 1 : 0, frames, margin },
    );
    this.streaks = [streak, was];
    const every = everyFrame ? 1 : trusted ? TRUSTED_EVERY : EVERY;
    if (this.tick++ % every) return;
    gpu.pass(
      LEARN,
      next,
      { room: old.tex, frame, streak: streak.tex },
      { ...uniforms(fit), trusted: trusted ? 1 : 0, rush: rush ? 1 : 0 },
    );
    gpu.mipmaps(next);
    this.pictures = [next, old];
    // A photo has no gaps.
    if (!trusted && this.tick % (every * GUESS_EVERY) < every) this.guess(next);
  }

  /** Draws the picture at any size, holes filled, with confidence in alpha. */
  private show(width: number, height: number): Target {
    const { gpu } = this;
    const textures = this.textures();
    const t = gpu.targets([], 1, width, height, gpu.RGBA8)[0]!;
    gpu.pass(SHOW_ROOM, t, textures, { gain: [1, 1, 1], offset: [0, 0, 0] });
    return t;
  }

  read(width: number, height: number): Plate {
    const { gpu } = this;
    const { gl } = gpu;
    const t = this.show(width, height);
    const rgba = new Uint8Array(width * height * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    gpu.release([t]);
    return { width, height, rgba, captured: false };
  }

  /** The picture as it is now, but some milliseconds later, so that no frame has to wait. */
  async readSoon(width: number, height: number): Promise<Plate> {
    const t = this.show(width, height);
    const rgba = this.gpu.readSoon(t);
    this.gpu.release([t]);
    return { width, height, rgba: await rgba, captured: false };
  }
}

export function uniforms(fit: ColourFit): Uniforms {
  return { gain: fit.gain, offset: fit.offset };
}
