import type { Gpu, Target } from '../../gl/gpu';
import { FLOOD, PLACE, SEED, SEED_AT } from './shaders';

/** How long one cell is on its way, and how much later than the first one the last one leaves. */
const ONE_S = 1;
const LATER_S = 0.5;
export const FLY_S = ONE_S + LATER_S;
/** Pixels along one side of a cell while it flies: enough to find the nearest cell. The edges come out sharp. */
const FINE = 4;
/** How far a cell can spread, in those pixels, is less than the sum of these. */
const JUMPS = [8, 4, 2, 1, 1];

/** Without a flood each cell is a square of this many times its size, which hides most of the gaps. */
const OVERSIZE = 1.5;

/** Finds where every cell is on its way, and which one is the nearest to each place on the grid. */
export class Flight {
  private places: Target[] = [];
  private flood: Target[] = [];

  /** `flown`: seconds since the first cell left. Returns the textures and numbers that the FLYING shader needs. */
  at(
    gpu: Gpu,
    links: WebGLTexture,
    cells: number,
    flown: number,
    /** Where the cells of the user are when they leave, if not at home. */
    starts: WebGLTexture | null = null,
    /** For slow computers: squares that overlap, instead of cells that flow into the gaps. */
    simple = false,
  ): {
    textures: { places: WebGLTexture; nearest: WebGLTexture; starts: WebGLTexture };
    uniforms: Record<string, number>;
  } {
    const { gl } = gpu;
    const fine = cells * FINE;
    const uniforms = { cells, flown, one: ONE_S, later: LATER_S, away: starts ? 1 : 0 };
    const from = { links, starts: starts ?? links };
    this.places = gpu.targets(this.places, 1, cells, cells, gpu.RGBA8);
    this.flood = gpu.targets(this.flood, 2, fine, fine, gpu.RGBA8);
    const [places] = this.places as [Target];
    gpu.pass(PLACE, places, from, uniforms);
    const [first] = this.flood as [Target, Target];
    gl.bindFramebuffer(gl.FRAMEBUFFER, first.fbo);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const wide = simple ? FINE * OVERSIZE : 1;
    gpu.points(
      SEED_AT,
      SEED,
      cells * cells,
      false,
      { links, places: places.tex },
      { ...uniforms, wide },
      first,
    );
    for (const jump of simple ? [] : JUMPS) {
      const [now, next] = this.flood as [Target, Target];
      gpu.pass(FLOOD, next, { nearest: now.tex, places: places.tex }, { cells, fine, jump });
      this.flood.reverse();
    }
    return {
      textures: { places: places.tex, nearest: this.flood[0]!.tex, starts: from.starts },
      uniforms: { ...uniforms, fine },
    };
  }

  dispose(gpu: Gpu): void {
    gpu.release([...this.places, ...this.flood]);
  }
}
