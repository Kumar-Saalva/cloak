import type { Box, Gpu, Target, Textures, Uniforms } from '../gl/gpu';
import { COPY, OVER, VERTEX } from '../gl/shaders';
import type { AvatarPicture, AvatarPose, FoundHand, Mask, Point } from '../shared/ml-protocol';
import { moved, type Face } from './face-pose';
import type { AirStrings } from './air-strings/strings';
import type { Drawing } from './drawing';
import type { Pictures } from './pictures';
import { byId, layersOf, withDefaults } from './index';
import type { Effect, FrameInput, Hand, Layer, Params, PosePoint, Registered } from './types';

/** Fade when an effect is switched on or off. */
const FADE_S = 0.25;
/** The past of the cut-out person: one picture every STEP_S, SLOTS of them. */
const STEP_S = 0.1;
const SLOTS = 10;

/** An effect that is switched on. */
export interface Active {
  id: string;
  params: Params;
  /** A change of this number plays a one-shot effect again. */
  starts: number;
}

/** What the runner needs to know about the frame, besides the pictures. */
export interface EffectFrame {
  mask: Mask | null;
  hands: Hand[];
  found: FoundHand[];
  drawing: Drawing;
  strings: AirStrings;
  pose: PosePoint[] | null;
  face: Face | null;
  /** How far the user is visible, 0..1. */
  visible: number;
  /** How loud the user speaks, 0..1. */
  voice: number;
  /** Asks for a picture of the avatar, and returns the last one that came. */
  avatar(pose: Omit<AvatarPose, 'width' | 'height' | 'dt'>): (AvatarPicture & { age: number }) | null;
  /** Monotonic, in seconds. */
  timeS: number;
  dt: number;
  particles: number;
  pictures: Pictures;
  /** The user's background picture, as named in the settings. */
  backdropId: string;
  /** Draws popups over everything else. */
  popups: ((f: FrameInput) => void) | null;
}

interface Running {
  plugin: Registered;
  effect: Effect;
  params: Params;
  amount: number;
  t: number;
  starts: number;
  wanted: boolean;
}

/** What an effect that is on, or still fading out, asks of the rest of the pipeline. */
export interface Needs {
  any: boolean;
  /** The person mask. */
  person: boolean;
  /** 0..1: how far the person is taken out of the picture so that an effect can draw them itself. */
  clean: number;
  hands: boolean;
  /** One hand is enough, but it is wanted in every frame. */
  oneHand: boolean;
  /** Two hands are wanted in every frame. */
  bothHands: boolean;
  /** Something else moves its hands instead of the user, so theirs must not show next to it. */
  hideHands: boolean;
  pose: boolean;
  face: boolean;
}
export const NO_NEEDS: Needs = {
  any: false,
  person: false,
  clean: 0,
  hands: false,
  oneHand: false,
  bothHands: false,
  hideHands: false,
  pose: false,
  face: false,
};

/** Runs the switched-on effects of one video in layer order. */
export class EffectRunner {
  private readonly running = new Map<string, Running>();
  private scenes: Target[] = [];
  private cuts: Target[] = [];
  private slots: Target[] = [];
  private taken: { at: number; slot: number }[] = [];
  private pastWanted = -Infinity;
  private puppet: { tex: WebGLTexture; shows: AvatarPicture | null } | null = null;

  constructor(private readonly gpu: Gpu) {}

  /** Effects that failed. They stay off, since a failing frame would show somebody who has vanished. */
  private readonly broken = new Set<string>();

  private compiled({ id, shaders }: Registered): boolean {
    try {
      return shaders.every((s) => (typeof s === 'string' ? this.gpu.ready(VERTEX, s) : this.gpu.ready(...s)));
    } catch (error) {
      this.drop(id, error);
      return false;
    }
  }

  private drop(id: string, error: unknown): void {
    // The whole picture is lost then, and the pipeline starts over.
    if (this.gpu.gl.isContextLost()) throw error;
    this.gpu.settle();
    console.error(`[cloak] the effect "${id}" failed and is off`, error);
    this.broken.add(id);
    this.running.delete(id);
  }

  /** Starts and stops effects, and says what the coming frame needs. */
  update(active: readonly Active[], dt: number): Needs {
    const { gpu } = this;
    const wanted = new Map(active.map((a) => [a.id, a]));
    for (const [id, { params, starts }] of wanted) {
      const known = this.running.get(id);
      const plugin = byId(id);
      if (!plugin) continue;
      if (known) {
        known.params = withDefaults(plugin, params);
        if (known.starts !== starts) known.t = 0;
        known.starts = starts;
      } else if (!this.broken.has(id) && this.compiled(plugin))
        this.running.set(id, {
          plugin,
          effect: plugin.create(),
          params: withDefaults(plugin, params),
          amount: 0,
          t: 0,
          starts,
          wanted: true,
        });
    }
    const needs: Needs = { ...NO_NEEDS };
    let twoHands = false;
    for (const [id, r] of this.running) {
      r.wanted = wanted.has(id);
      r.amount = Math.min(1, Math.max(0, r.amount + (r.wanted && !r.effect.waiting?.() ? dt : -dt) / FADE_S));
      if (!r.wanted && r.amount === 0) {
        r.effect.dispose?.(gpu);
        this.running.delete(id);
        continue;
      }
      r.t += dt;
      const { room } = r.plugin;
      const models = [...r.plugin.models, ...(r.plugin.alsoNeeds?.(r.params) ?? [])];
      const layers = layersOf(r.plugin, r.params);
      needs.any = true;
      needs.person ||=
        models.includes('segmenter') || layers.some((l) => l === 'background' || l === 'person');
      if (room) needs.clean = Math.max(needs.clean, r.amount);
      if (models.includes('hands')) {
        needs.hands = true;
        needs.hideHands ||= room === true;
        twoHands ||= !r.plugin.oneHand;
        needs.bothHands ||= r.plugin.bothHands === true;
      }
      needs.pose ||= models.includes('pose');
      needs.face ||= models.includes('face');
    }
    needs.oneHand = needs.hands && !twoHands;
    return needs;
  }

  /** Makes the targets that the compositor draws the picture and the person into. */
  targets(w: number, h: number): { scene: Target; person: Target } {
    const { gpu } = this;
    this.scenes = gpu.targets(this.scenes, 2, w, h, gpu.RGBA8);
    this.cuts = gpu.targets(this.cuts, 2, w, h, gpu.RGBA8);
    return { scene: this.scenes[0] as Target, person: this.cuts[0] as Target };
  }

  /**
   * `cut`: whether the person was drawn into their target. `clean`: how far they were taken out of the
   * picture. The result is drawn to the canvas.
   */
  render(frame: WebGLTexture, cut: boolean, clean: number, e: EffectFrame): void {
    let { face } = e;
    const { gpu } = this;
    const at = (layer: Layer): Running[] =>
      [...this.running.values()]
        .filter((r) => layersOf(r.plugin, r.params).includes(layer))
        .sort((a, b) => a.plugin.order - b.plugin.order);
    const [w, h] = [this.scenes[0]?.w ?? 1, this.scenes[0]?.h ?? 1];

    const common = (r: Pick<Running, 'amount' | 't'>): Uniforms => ({
      amount: r.amount,
      time: r.t % 600,
      aspect: w / h,
      size: [w, h],
    });
    const swap = (pair: Target[]): void => void pair.reverse();
    const input = (r: Pick<Running, 'amount' | 't' | 'params'>): FrameInput => {
      const { scenes, cuts } = this;
      const pass = (pair: Target[], fragment: string, uniforms: Uniforms, textures: Textures): void => {
        const [now, next] = pair as [Target, Target];
        gpu.pass(
          fragment,
          next,
          { scene: scenes[0]?.tex ?? now.tex, person: cuts[0]?.tex ?? now.tex, ...textures },
          { ...common(r), ...uniforms },
        );
        swap(pair);
      };
      return {
        gpu,
        width: w,
        height: h,
        t: r.t,
        dt: e.dt,
        amount: r.amount,
        params: r.params,
        mask: e.mask,
        hands: e.hands,
        found: e.found,
        drawing: e.drawing,
        strings: e.strings,
        pose: e.pose,
        get face() {
          return face;
        },
        visible: e.visible,
        voice: e.voice,
        particles: e.particles,
        frame,
        get scene() {
          return (scenes[0] as Target).tex;
        },
        get person() {
          return (cuts[0] as Target).tex;
        },
        draw: (fragment, uniforms = {}, textures = {}) => pass(scenes, fragment, uniforms, textures),
        recut: (fragment, uniforms = {}, textures = {}) => pass(cuts, fragment, uniforms, textures),
        retouch: (fragment, uniforms = {}, textures = {}) => {
          const power = r.amount * (face?.shown ?? 0);
          const [scene, person] = [scenes[0] as Target, cuts[0] as Target];
          if (power * (1 - clean) > 0)
            pass(
              scenes,
              fragment,
              { ...uniforms, power: power * (1 - clean) },
              { ...textures, picture: scene.tex },
            );
          if (cut && power > 0)
            pass(cuts, fragment, { ...uniforms, power }, { ...textures, picture: person.tex });
        },
        lay: (picture: WebGLTexture, box: Box) => {
          const power = r.amount * (face?.shown ?? 0);
          if (power * (1 - clean) > 0) gpu.lay(scenes[0] as Target, picture, box, power * (1 - clean));
          if (cut && power > 0) gpu.lay(cuts[0] as Target, picture, box, power);
        },
        moveFace: (k: number, by: Point) => {
          if (face) face = moved(face, k, by);
        },
        avatar: (wanted) => {
          const shown = e.avatar(wanted);
          if (!shown) return null;
          this.puppet ??= { tex: gpu.texture(), shows: null };
          if (this.puppet.shows?.rgba !== shown.rgba) {
            this.puppet.shows = shown;
            gpu.upload(this.puppet.tex, shown.width, shown.height, 4, shown.rgba);
          }
          return { picture: this.puppet.tex, age: shown.age };
        },
        points: (vertex, fragment, count, uniforms = {}, additive = false) => {
          if (count >= 1)
            gpu.points(
              vertex,
              fragment,
              Math.round(count),
              additive,
              {},
              { ...common(r), ...uniforms },
              scenes[0],
            );
        },
        sprite: (p, middle, height, turn = 0, alpha = 1) => {
          const half = height / 2;
          const wide = (half * p.width * h) / (p.height * w);
          gpu.sprite(scenes[0] as Target, p.texture(r.t), [...middle, wide, half], turn, alpha);
        },
        picture: (request) => e.pictures.get(gpu, request),
        backdrop: () => (e.backdropId ? e.pictures.get(gpu, { kind: 'image', id: e.backdropId }) : null),
        past: () => {
          this.pastWanted = e.timeS;
          return this.taken.map(({ at: then, slot }) => ({
            picture: (this.slots[slot] as Target).tex,
            age: e.timeS - then,
          }));
        },
      };
    };

    const run = (layer: Layer): boolean => {
      const list = at(layer);
      for (const r of list)
        try {
          r.effect.render(input(r), layer);
        } catch (error) {
          this.drop(r.plugin.id, error);
        }
      return list.length > 0;
    };
    run('face');
    const behind = run('background');
    if (cut) this.record(e.timeS);
    const changed = run('person');
    if (cut && (behind || changed)) input({ amount: 1, t: 0, params: {} }).draw(OVER);
    run('foreground');
    run('post');
    e.popups?.(input({ amount: 1, t: e.timeS, params: {} }));
    gpu.pass(COPY, null, { picture: (this.scenes[0] as Target).tex }, {});
  }

  /** Keeps small copies of the cut-out person, but only while an effect asks for them. */
  private record(now: number): void {
    const { gpu } = this;
    if (now - this.pastWanted > 1) {
      if (this.slots.length) gpu.release(this.slots);
      this.slots = [];
      this.taken = [];
      return;
    }
    if (this.taken[0] && now - this.taken[0].at < STEP_S) return;
    const from = this.cuts[0] as Target;
    const fresh = this.slots;
    this.slots = gpu.targets(this.slots, SLOTS, from.w >> 1, from.h >> 1, gpu.RGBA8);
    if (fresh !== this.slots) this.taken = [];
    const used = new Set(this.taken.map((x) => x.slot));
    const slot =
      this.taken.length < SLOTS ? this.slots.findIndex((_, i) => !used.has(i)) : this.taken.pop()!.slot;
    gpu.pass(KEEP, this.slots[slot] as Target, { person: from.tex }, {});
    this.taken.unshift({ at: now, slot });
  }
}

const KEEP = `#version 300 es
precision mediump float;
in vec2 uv;
out vec4 o;
uniform sampler2D person;
void main() { o = texture(person, uv); }`;
