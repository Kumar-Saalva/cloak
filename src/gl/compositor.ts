import { EffectRunner, type EffectFrame } from '../effects/runner';
import type { ColourFit } from '../pipeline/exposure';
import type { Quality } from '../pipeline/quality';
import type { ClassMask, Mask, MaskImage, Point } from '../shared/ml-protocol';
import type { TransitionName } from '../shared/types';
import { Gpu, type Target } from './gpu';
import { Room, uniforms, type Plate } from './room';
import * as S from './shaders';

export type Region = keyof typeof S.REGION;

/** Everything about one frame that decides what is hidden. */
export interface SceneInput {
  frame: VideoFrame;
  /** Null when a mode runs without the person model. */
  mask: Mask | null;
  classes: ClassMask | null;
  /** How far the head has moved since `classes` was made. */
  drift: Point;
  /** Hands count as the person, even those that the person model has missed. */
  hideHands: boolean;
  /** A region found on the CPU: hands or the magic cloth. While learning, what to keep out of the room. */
  shape: MaskImage | null;
  /** Starting picture of the room. */
  plate: Plate;
  fit: ColourFit;
  region: Region;
  learn: boolean;
  /** Camera frames since the last scene. */
  frames: number;
  /** How far from the shape nothing is learned: a mip level, so each step doubles it. */
  margin: number;
  /** The camera has just moved and the room picture does not fit. */
  astray: boolean;
  /** Learn faster: the room picture was just lined up with a new view. */
  rush: boolean;
  quality: Quality;
}

export interface LookInput {
  transition: TransitionName;
  /** 0 = visible, 1 = fully in the mode. */
  progress: number;
  /** How hidden the region gets at progress 1: 1, or less for a ghost. */
  strength: number;
  tint: number;
  refraction: number;
  /** Where a teleported person is drawn, as a fraction of the width. */
  shift: number;
  timeS: number;
  /** In pixels of a 720p frame; scaled to the actual size here. */
  dilatePx: number;
  featherPx: number;
}

/** Set when effects are on. */
export interface EffectsInput extends EffectFrame {
  /** An effect needs the person cut out. */
  cut: boolean;
  /** 0..1: how far they are also taken out of the picture. */
  clean: number;
}

/** Growing a mask further than this in one pass would cost too much, at half resolution. */
const MAX_RADIUS = 24;
/** Extra growth at full motion, in 720p pixels, for blur the camera leaves around a moving person. */
const MOTION_PX = 12;
const EMPTY = new Uint8Array(4);

export class Compositor {
  private readonly gpu = new Gpu();
  readonly effects = new EffectRunner(this.gpu);
  private readonly room = new Room(this.gpu);
  private readonly frameTex = this.gpu.texture(true);
  private readonly maskTex = this.gpu.texture(true);
  private readonly classTex = this.gpu.texture(true);
  private readonly shapeTex = this.gpu.texture(true);
  private seam: Target[] = [];
  private history: Target[] = [];
  private work: Target[] = [];
  private uploaded: { classes: ClassMask | null | undefined; shape: MaskImage | null | undefined } = {
    classes: undefined,
    shape: undefined,
  };

  constructor() {
    const passes = [
      S.HIDE,
      S.BILATERAL,
      S.DILATE,
      S.FEATHER,
      S.COMPOSITE,
      S.CUT,
      S.COPY,
      S.OVER,
      S.LOAD_ROOM,
      S.STREAK,
      S.LEARN,
      S.FILL,
      S.HAZE,
      S.SOURCE,
      S.SEAM,
    ];
    this.gpu.compile([
      ...passes.map((fragment): [string, string] => [S.VERTEX, fragment]),
      [S.DUST_VERTEX, S.DUST_FRAGMENT],
      [S.SPARKLE_VERTEX, S.SPARKLE_FRAGMENT],
    ]);
  }

  get lost(): boolean {
    return this.gpu.gl.isContextLost();
  }

  private upload(frame: VideoFrame): void {
    const { gl } = this.gpu;
    gl.bindTexture(gl.TEXTURE_2D, this.frameTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame);
    gl.generateMipmap(gl.TEXTURE_2D);
  }

  /** Uploads the frame, works out the hidden region at mask resolution, and learns the room. */
  private analyse(s: SceneInput, rarely = false): Target {
    const { gpu } = this;
    const w = s.frame.displayWidth;
    const h = s.frame.displayHeight;
    this.upload(s.frame);
    const size: [number, number] = s.mask ? [s.mask.width, s.mask.height] : [256, 144];
    if (s.mask) gpu.upload(this.maskTex, size[0], size[1], 1, s.mask.data, true);
    else gpu.upload(this.maskTex, 1, 1, 1, EMPTY, true);
    if (this.uploaded.classes !== s.classes) {
      if (s.classes) gpu.upload(this.classTex, s.classes.width, s.classes.height, 2, s.classes.data, true);
      else gpu.upload(this.classTex, 1, 1, 2, EMPTY, true);
      this.uploaded.classes = s.classes;
    }
    if (this.uploaded.shape !== s.shape) {
      if (s.shape) gpu.upload(this.shapeTex, s.shape.width, s.shape.height, 1, s.shape.data, true);
      else gpu.upload(this.shapeTex, 1, 1, 1, EMPTY, true);
      this.uploaded.shape = s.shape;
    }

    this.room.prepare(s.plate, w, h);
    this.history = gpu.targets(this.history, 2, size[0], size[1], gpu.R8);
    const [previous, now] = this.history as [Target, Target];
    gpu.pass(
      S.HIDE,
      now,
      {
        mask: this.maskTex,
        classes: this.classTex,
        shape: this.shapeTex,
        previous: previous.tex,
        frame: this.frameTex,
        ...this.room.textures(),
      },
      {
        ...uniforms(s.fit),
        region: { int: S.REGION[s.region] },
        drift: s.drift,
        astray: s.astray ? 1 : 0,
        hands: s.hideHands ? 1 : 0,
      },
    );
    this.history = [now, previous];
    if (s.learn)
      this.room.learn(
        this.frameTex,
        this.maskTex,
        now.tex,
        this.shapeTex,
        size,
        s.fit,
        rarely,
        s.frames,
        s.rush,
        s.margin,
      );
    return now;
  }

  /** Watches the room without producing a picture. */
  learn(s: SceneInput): void {
    this.analyse(s, true);
    this.gpu.gl.flush();
  }

  render(s: SceneInput, look: LookInput, fx: EffectsInput | null = null): OffscreenCanvas {
    const { gpu } = this;
    const { canvas } = gpu;
    const { quality } = s;
    const hiding = look.progress > 0;
    const cut = (fx?.cut ?? false) && s.mask !== null;
    const clean = cut ? (fx?.clean ?? 0) : 0;
    let region: Target | null = null;
    if (hiding || cut || s.learn) region = this.analyse(s, !hiding);
    else this.upload(s.frame);
    const w = Math.round((s.frame.displayWidth * quality.resolution) / 2) * 2;
    const h = Math.round((s.frame.displayHeight * quality.resolution) / 2) * 2;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const into = fx ? this.effects.targets(w, h) : null;

    // Refinement runs at half size: a quarter of the cost, and the edge is feathered anyway.
    this.work = gpu.targets(this.work, 5, w >> 1, h >> 1, gpu.R8);
    const [a, b, tight, body, whole] = this.work as [Target, Target, Target, Target, Target];
    const px = (v: number): number => Math.min(MAX_RADIUS, Math.round((v * h) / 720 / 2));
    // Growing everything except the head would eat into the face.
    const motion = s.region === 'exceptHead' ? 0 : (s.mask?.motion ?? 0);
    const refine = (from: WebGLTexture, size: number[], to: Target): void =>
      gpu.pass(
        S.BILATERAL,
        to,
        { mask: from, frame: this.frameTex },
        { maskSize: size, reach: { int: quality.refine ? 2 : 1 } },
      );
    /** Grows and softens a mask, through `b`. */
    const widen = (from: Target, to: Target): void => {
      const grow = { int: px(look.dilatePx + MOTION_PX * motion) };
      const soft = { int: px(look.featherPx) };
      const right = [1 / a.w, 0];
      const down = [0, 1 / a.h];
      gpu.pass(S.DILATE, b, { mask: from.tex }, { stride: right, radius: grow });
      gpu.pass(S.DILATE, to, { mask: b.tex }, { stride: down, radius: grow });
      gpu.pass(S.FEATHER, b, { mask: to.tex }, { stride: right, radius: soft });
      gpu.pass(S.FEATHER, to, { mask: b.tex }, { stride: down, radius: soft });
    };
    // The region found for hiding also covers what the person holds or wears; the plain mask does not.
    const fuller = s.region === 'person' && (hiding || clean > 0);
    if (region && (hiding || fuller)) refine(region.tex, [region.w, region.h], tight);
    if (hiding) widen(tight, a);
    const known = fuller ? tight : body;
    if (cut && s.mask && known === body) refine(this.maskTex, [s.mask.width, s.mask.height], body);
    if (clean > 0) widen(known, whole);

    const span = [s.mask?.left ?? 0, s.mask?.right ?? 1];
    // One dust grain per 4 px of a 720p-wide picture at full quality: up to 58k cells, about a third
    // of which lie on a seated person.
    const columns = Math.round(320 * Math.sqrt(quality.particles));
    const grid = [columns, Math.round((columns * h) / w)];
    const style = {
      transition: { int: S.TRANSITION[look.transition] },
      progress: look.progress,
      strength: look.strength,
      tint: look.tint,
      shift: look.shift,
      dustGrid: grid,
      span,
    };
    if (hiding || clean > 0) {
      this.seam = gpu.targets(this.seam, 2, 48, 27, gpu.COLOUR);
      const [rough, seam] = this.seam as [Target, Target];
      gpu.pass(
        S.SEAM,
        rough,
        { frame: this.frameTex, mask: (clean > 0 ? whole : a).tex, ...this.room.textures() },
        { ...uniforms(s.fit), most: s.region === 'shape' ? 0.08 : 0.18 },
      );
      gpu.pass(S.HAZE, seam, { picture: rough.tex }, {});
      gpu.pass(
        S.COMPOSITE,
        into?.scene ?? null,
        {
          frame: this.frameTex,
          mask: a.tex,
          tight: tight.tex,
          seam: seam.tex,
          whole: whole.tex,
          ...this.room.textures(),
        },
        // Time is kept small: shader noise loses precision as it grows.
        { ...uniforms(s.fit), ...style, refraction: look.refraction, clean, time: look.timeS % 600 },
      );
    } else gpu.pass(S.COPY, into?.scene ?? null, { picture: this.frameTex }, {});
    if (into && cut)
      gpu.pass(
        S.CUT,
        into.person,
        { frame: this.frameTex, mask: a.tex, body: known.tex, raw: this.maskTex },
        style,
      );
    const moving = look.progress > 0 && look.progress < 1;
    if (moving && look.transition === 'dust')
      gpu.points(
        S.DUST_VERTEX,
        S.DUST_FRAGMENT,
        (grid[0] ?? 0) * (grid[1] ?? 0),
        false,
        { frame: this.frameTex, mask: a.tex },
        { grid, canvas: [w, h], progress: look.progress, span },
        into?.scene,
      );
    if (moving && look.transition === 'sparkle') {
      const stars = [
        Math.round(160 * Math.sqrt(quality.particles)),
        Math.round(90 * Math.sqrt(quality.particles)),
      ];
      gpu.points(
        S.SPARKLE_VERTEX,
        S.SPARKLE_FRAGMENT,
        (stars[0] ?? 0) * (stars[1] ?? 0),
        true,
        { mask: a.tex },
        { grid: stars, canvas: [w, h], progress: look.progress, time: look.timeS % 600 },
        into?.scene,
      );
    }
    if (fx) this.effects.render(this.frameTex, cut, clean, fx);
    return canvas;
  }

  /** What Cloak currently believes the empty room looks like. */
  readRoom(width: number, height: number): Plate {
    return this.room.read(width, height);
  }

  /** The same, without waiting for the graphics chip. */
  readRoomSoon(width: number, height: number): Promise<Plate> {
    return this.room.readSoon(width, height);
  }

  /** What a model made of the parts that were never seen. Null: the plain guess again. */
  paintRoom(picture: Uint8Array | null, size: number): void {
    this.room.paint(picture, size);
  }

  /** Drops what was learned since the photo was taken. */
  reloadRoom(): void {
    this.room.reload();
  }

  dispose(): void {
    this.gpu.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
