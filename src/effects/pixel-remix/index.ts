import type { Gpu, Target } from '../../gl/gpu';
import type { Effect, EffectPlugin, FrameInput } from '../types';
import type { Point } from '../../shared/ml-protocol';
import { partsOf, theUser, toBody, type Body, type Grid, type Outline } from './body';
import { HEAD, Tracker } from './track';
import { askPortrait, askSolver, canRemix, leaveSolver, tell } from './link';
import { Links } from './links';
import { STEPS } from './levels';
import { LOOK, lookOf, PICTURE, type Look } from './look';
import { Pace } from './pace';
import type { Placed, Portrait } from './portrait';
import { UNUSED, type RemixAnswer } from './session';
import { Flight, FLY_S } from './flight';
import { FLOOD, FLYING, PLACE, REMEMBER, SEED, SEED_AT, SETTLED } from './shaders';

/** Cells along one side of the grid, unless the user wants others. */
const CELLS = 96;
/** Smaller cells would be smeared by Meet's compression: 6 pixels of a 720p picture. */
const SMALLEST = 6 / 720;
/** Room around the user and the portrait for the cells that do not fit in. */
const MARGIN = 1.12;
/** This much of the portrait stands below the user's lower edge, so that the picture's own edge stays out of view. */
const SUNK = 0.04;
/** How fast a remembered colour follows the camera: as it is shown, and as the solver gets it. */
const SHOWN_S = 0.065;
const SOLVED_S = 0.095;
/** Milliseconds of work for each answer until it is settled. The cells are still at home then. */
const WORK_MS = 100;
/** And later, when the user has changed a lot at once. Then every answer is shown. */
const QUICK_MS = 15;
/** Cells of the user that it takes to begin. */
const ENOUGH = 200;
/** A user smaller than this, in squares of the picture's height, is not there. */
const LEAST = 0.01;
/** For so long the picture stays without them. */
const HOLD_S = 0.3;
/** After a failure. */
const RETRY_S = 1;
/** So many cells of a new picture may be beyond the edge of the grid. */
const BEYOND = 2;
/** The user's head by the measure of `headOf`: from the brow to the chin, and from the hair to the chin. */
const [BROW, CHIN, HAIR, CHEEKS] = [-0.62, 0.72, -1, 0.62];
/** A picture's face is this much larger than the user's, so that it reaches their hair and ears. */
const COVER = 1.12;
/** The side of the grid around the head and neck, and its middle. */
const [HEAD_SIDE, HEAD_MIDDLE] = [3.1, -0.2];

/** Cells along one side on a slow computer. */
const COARSE = 64;

let keys = 0;

/** The grid around the user and the portrait, and where the portrait stands on it. */
export function layout(
  portrait: Portrait,
  body: Body,
  outline: Outline,
  cells = CELLS,
): { grid: Grid; at: Placed['at'] } {
  const { box, middle } = outline;
  const { w, h, foot } = stand(portrait, outline);
  const [left, right] = [Math.min(box[0], middle[0] - w / 2), Math.max(box[2], middle[0] + w / 2)];
  const [top, bottom] = [Math.min(box[1], foot - h), Math.max(box[3], foot)];
  const length = Math.max(cells * SMALLEST, Math.max(right - left, bottom - top) * MARGIN);
  const [x, y] = toBody(body, [(left + right) / 2, (top + bottom) / 2]);
  const grid = { x, y, side: length / body.scale };
  return { grid, at: onGrid(grid, body, [middle[0], foot], cells) };
}
/** Where a place in the picture is on the grid, in cells. */
function onGrid(grid: Grid, body: Body, at: Point, cells: number): Point {
  const [x, y] = toBody(body, at);
  return [((x - grid.x) / grid.side + 0.5) * cells, ((y - grid.y) / grid.side + 0.5) * cells];
}
/** How large the portrait is, and where its lower edge is. */
function stand({ box, fill }: Portrait, o: Outline): { w: number; h: number; foot: number } {
  const side = Math.sqrt(o.area / fill);
  const [w, h] = [(box[2] - box[0]) * side, (box[3] - box[1]) * side];
  // It stands on the lower edge of the picture, as somebody at a desk seems to, unless the user floats above it.
  return { w, h, foot: Math.min(o.box[3] + h * SUNK, o.middle[1] + h / 2) };
}
/** Another picture on the same grid, or null if it is too large for that. */
export function placeOn(
  grid: Grid,
  portrait: Portrait,
  body: Body,
  outline: Outline,
  cells: number,
): Placed | null {
  const { w, h, foot } = stand(portrait, outline);
  const at = onGrid(grid, body, [outline.middle[0], foot], cells);
  const [wide, high] = [w, h].map((v) => (v / body.scale / grid.side) * cells) as [number, number];
  const over = Math.max(wide / 2 - at[0], at[0] + wide / 2 - cells, high - at[1], at[1] - cells);
  return over > BEYOND ? null : { portrait, at };
}
/** A picture on the user's head: its face on theirs, or else all of it over theirs. */
export function layoutHead(
  portrait: Portrait,
  body: Body,
  cells = CELLS,
  /** The one in use, since all that is known of the user is on it. */
  known: Grid | null = null,
): { grid: Grid; place: Placed } {
  const grid = known ?? {
    x: 0,
    y: HEAD_MIDDLE,
    side: Math.max(HEAD_SIDE, (cells * SMALLEST) / body.scale),
  };
  const { face, box } = portrait;
  const [middle, top, foot] = face ?? [(box[0] + box[2]) / 2, box[1], box[3]];
  const side = face
    ? ((CHIN - BROW) * COVER) / (foot - top)
    : Math.max((CHIN - HAIR) / (foot - top), (2 * CHEEKS) / (box[2] - box[0]));
  const theirs = face ? (BROW + CHIN) / 2 : (HAIR + CHIN) / 2;
  const [left, up] = [-middle * side, theirs - ((top + foot) / 2) * side];
  const cell = cells / grid.side;
  return {
    grid,
    place: {
      portrait,
      side: side * cell,
      at: [
        (left + ((box[0] + box[2]) / 2) * side - grid.x) * cell + cells / 2,
        (up + box[3] * side - grid.y) * cell + cells / 2,
      ],
      own: true,
    },
  };
}

/** One user, one grid. It is thrown away when that has to be another one. */
interface Arrangement extends Effect {
  waiting(): boolean;
  /** The new picture does not fit on this grid. */
  readonly over: boolean;
}

function arrange(cells: number, headOnly: boolean, pace: Pace): Arrangement {
  const count = cells * cells;
  const key = ++keys;
  let gone = false;
  let over = false;
  let portrait: Portrait | null = null;
  /** Which picture that is, and which one it should be. */
  let has = '';
  let wanted = PICTURE;
  let loading = false;
  let wait = 0;
  const tracker = new Tracker(headOnly ? HEAD : undefined);
  let body: Body | null = null;
  /** Seconds since the user was last in view. */
  let absent = 0;
  /** They were out of view, and it is not known yet where they are back. */
  let away = false;
  /** Answers to an earlier question no longer count. */
  let visits = 0;
  /** Of the grid, nothing is known yet. */
  let fresh = true;
  let grid: Grid | null = null;
  let place: Placed | null = null;
  /** The solver knows of the picture, and has found good places for all cells. */
  let begun = false;
  let settled = false;
  let asking = false;
  /** Seconds since the cells left for the portrait. Backwards when they fly home. */
  let flown = 0;
  /** They know where to go. */
  let arranged = false;
  /** The next answer is for another picture than the one that is shown. */
  let changing = false;
  /** They did not leave from home but from the picture before. */
  let crossing = false;
  /** They fly home and out again, because the user wants to see it once more. */
  let again = false;
  let replay: unknown;
  /** The user can be shown as cells. */
  let ready = false;
  let leaving = false;
  /** Which cells are the user, while all are still at home. */
  let atHome: Uint8Array | null = null;
  const flight = new Flight();
  let answer: RemixAnswer | null = null;
  let curve: Uint8Array | null = null;
  let levelled = false;
  let picture: Uint8Array | null = null;
  const links = new Links(count);
  type Name = 'mask' | 'links' | 'blend' | 'starts' | 'levels' | 'picture';
  let textures: Record<Name, WebGLTexture> | null = null;
  let shown: Target[] = [];
  let solved: Target[] = [];
  const failed = (e: unknown): void => {
    console.warn('[cloak] Pixel Remix', e);
    wait = RETRY_S;
    begun = settled = false;
  };

  const load = (): void => {
    if (has === wanted || loading) return;
    loading = true;
    const name = wanted;
    askPortrait(name)
      .then((p) => {
        [portrait, has, place] = [p, name, null];
        begun = settled = false;
        answer = null;
        visits++;
        changing = arranged;
      }, failed)
      .finally(() => (loading = false));
  };
  /** Sends the grid to the solver, without waiting for the graphics chip or the answer. */
  const solve = (gpu: Gpu, look: Look): void => {
    if (asking || !solved[0]) return;
    asking = true;
    const first = !begun;
    const visit = visits;
    const name = has;
    begun = true;
    gpu
      .readSoon(solved[0])
      .then((user) => {
        // In the first frames the outline of the user may not be there yet.
        if (first && user.reduce((n, v, i) => (i % 4 === 3 && v > 127 ? n + 1 : n), 0) < ENOUGH) {
          begun = false;
          return null;
        }
        // The solver takes the cells away.
        if (!arranged) atHome = user.filter((_, i) => i % 4 === 3);
        return askSolver({
          key,
          size: cells,
          cells: user,
          place: first ? place : null,
          fresh: first,
          nearness: look.nearness,
          ms: settled ? QUICK_MS : WORK_MS,
          // What is on its way keeps its goal.
          polish: flown === FLY_S && pace.polish(),
          levels: look.levels,
          eyes: look.eyes,
        });
      })
      .then((a) => {
        if (a && name === has) picture = a.picture ?? picture;
        if (visit !== visits || !a) return;
        settled ||= a.settled;
        if (settled) answer = a;
        curve = a.curve ? Uint8Array.from(a.curve, (v) => v * 255 + 0.5) : null;
        levelled = a.curve !== null;
        tell({ helping: a.helping });
      }, failed)
      .finally(() => {
        asking = false;
        if (gone) leaveSolver(key);
      });
  };

  /** Starts with what is shown now: where each cell of the user is, or home if it is not in there. */
  const starts = (): Uint8Array => {
    const at = Uint8Array.from({ length: count * 4 }, (_, i) => [(i >> 2) & 255, i >> 10, 0, 0][i & 3]!);
    links.now.forEach((s, d) => {
      if (s !== UNUSED) at.set([d & 255, d >> 8], s * 4);
    });
    return at;
  };

  return {
    // Until there are cells the user stays as they are. Once these are home again, so are they.
    waiting: () => !ready || away || (leaving && flown === 0),
    get over() {
      return over;
    },
    render(f: FrameInput) {
      wait = Math.max(0, wait - f.dt);
      const { gpu, mask } = f;
      const look = lookOf(f.params);
      wanted = String(f.params.picture ?? PICTURE);
      leaving = f.params.leaving === true;
      const linked = canRemix() && !wait;
      if (linked && !leaving) load();
      if (!mask || !portrait) return;
      const aspect = f.width / f.height;
      const user = theUser(mask, partsOf(f.pose));
      const here = user.outline.area > LEAST;
      absent = here ? 0 : absent + f.dt;
      // For a moment the picture stays as it is. Then it fades out.
      if (absent > HOLD_S && grid && !away) {
        away = true;
        visits++;
        answer = null;
        tracker.lose();
      }
      if (here)
        body =
          tracker.next(
            { data: user.data, width: mask.width, height: mask.height },
            user.outline,
            f.pose,
            aspect,
            f.dt,
          ) ?? body;
      if (!body) return;
      const known = here && tracker.body !== null;
      if (!grid || (!place && known)) {
        if (headOnly) ({ grid, place } = layoutHead(portrait, body, cells, grid));
        else if (grid) {
          place = placeOn(grid, portrait, body, user.outline, cells);
          if (!place) return void (over = true);
        } else {
          const made = layout(portrait, body, user.outline, cells);
          grid = made.grid;
          place = { portrait, at: made.at };
        }
      }
      // Back again, perhaps at another place and with other clothes.
      if (away) {
        fresh = true;
        away = !known;
      }
      textures ??= {
        mask: gpu.texture(),
        links: gpu.texture(),
        blend: gpu.texture(),
        starts: gpu.texture(),
        levels: gpu.texture(),
        picture: gpu.texture(),
      };
      shown = gpu.targets(shown, 2, cells, cells, gpu.RGBA8);
      solved = gpu.targets(solved, 2, cells, cells, gpu.RGBA8);
      gpu.upload(textures.mask, mask.width, mask.height, 2, user.data);
      const where = {
        body: [body.x, body.y, body.scale, body.tilt],
        grid: [grid.x, grid.y, grid.side],
        cells,
        aspect,
        amount: f.amount,
        headOnly: headOnly ? 1 : 0,
        look: look.style,
        levelled: levelled ? 1 : 0,
        tint: look.tint,
      };
      if (known) {
        for (const [pair, seconds] of [
          [shown, SHOWN_S],
          [solved, SOLVED_S],
        ] as const) {
          const [before, next] = pair as [Target, Target];
          gpu.pass(
            REMEMBER,
            next,
            { person: f.person, frame: f.frame, mask: textures.mask, before: before.tex },
            { ...where, keep: Math.exp(-f.dt / seconds), fresh: fresh ? 1 : 0 },
          );
          pair.reverse();
        }
        fresh = false;
      }
      if (linked && known && place && !leaving) solve(gpu, look);
      if (atHome && !arranged) {
        links.set(
          Uint16Array.from(atHome, (a, i) => (a > 127 ? i : UNUSED)),
          true,
        );
        ready = true;
      }
      atHome = null;
      if (answer && (flown === 0 || flown === FLY_S)) {
        crossing = changing && flown === FLY_S;
        if (crossing) {
          gpu.upload(textures.starts, cells, cells, 4, starts());
          flown = 0;
        }
        changing = false;
        // At home nobody can tell where a cell will go.
        links.set(answer.from, flown === 0);
        answer = null;
        arranged = ready;
      }
      const { replay: asked } = f.params;
      if (asked !== undefined && asked !== replay) [replay, again] = [asked, flown > 0];
      // From one picture to the next there is no way home, so they arrive first.
      if ((leaving || again) && !crossing) flown = Math.max(0, flown - f.dt);
      else if (arranged) {
        if (flown === 0 && !leaving) tell({ flying: true });
        flown = Math.min(FLY_S, flown + f.dt);
      }
      if (flown === FLY_S) crossing = false;
      if (flown === 0) again = false;
      if (links.pass(f.dt)) gpu.upload(textures.blend, cells, cells, 1, links.blend);
      if (links.changed) gpu.upload(textures.links, cells, cells, 4, links.pixels);
      links.changed = false;
      if (curve) gpu.upload(textures.levels, STEPS, 1, 1, curve);
      curve = null;
      // Not before the cells are on their way to it.
      if (picture && !changing) {
        gpu.upload(textures.picture, cells, cells, 4, picture);
        picture = null;
      }
      // Also while the solver is late or starts again: then the last arrangement stays.
      if (f.amount === 0) return;
      const pictures = {
        frame: f.frame,
        mask: textures.mask,
        memory: shown[0]!.tex,
        links: textures.links,
        levels: textures.levels,
        picture: textures.picture,
      };
      if (flown === FLY_S) f.recut(SETTLED, where, { ...pictures, blend: textures.blend });
      else {
        const way = flight.at(
          gpu,
          textures.links,
          cells,
          flown,
          crossing ? textures.starts : null,
          pace.simple,
        );
        f.recut(FLYING, { ...where, ...way.uniforms }, { ...pictures, ...way.textures });
      }
    },
    dispose(gpu) {
      gone = true;
      gpu.release([...shown, ...solved]);
      flight.dispose(gpu);
      for (const t of Object.values(textures ?? {})) gpu.gl.deleteTexture(t);
      if (!asking) leaveSolver(key);
    },
  };
}

/** Starts again when the grid has to be another one. For that moment the user is shown as they are. */
function create(headOnly: boolean): Effect {
  let now: Arrangement | null = null;
  let cells = 0;
  const pace = new Pace();
  return {
    waiting: () => !now || now.waiting(),
    render(f: FrameInput, layer) {
      pace.next(f.dt, f.particles < 1);
      const wanted = pace.coarse ? COARSE : lookOf(f.params).cells;
      if (!now || cells !== wanted || now.over) {
        now?.dispose?.(f.gpu);
        now = arrange((cells = wanted), headOnly, pace);
      }
      now.render(f, layer);
    },
    dispose(gpu) {
      now?.dispose?.(gpu);
      tell({ helping: false });
    },
  };
}

const COMMON = {
  category: 'body',
  layer: 'person',
  // Only one of the two at a time.
  group: 'remix',
  params: LOOK,
  shaders: [REMEMBER, SETTLED, PLACE, [SEED_AT, SEED], FLOOD, FLYING],
} as const;
/** The user's own pixels rearrange into a picture. */
export const REMIX: EffectPlugin = {
  ...COMMON,
  id: 'remix',
  name: 'Pixel Remix',
  // The hands only to hide them: a raised one often is missing in the outline of the person.
  models: ['segmenter', 'pose', 'hands'],
  room: true,
  voice: ['pixel remix', 'remix', 'remix me'],
  create: () => create(false),
};
/** The same with only their head and neck, which needs no picture of the room. */
export const REMIX_HEAD: EffectPlugin = {
  ...COMMON,
  id: 'remixhead',
  name: 'Pixel Remix, head only',
  models: ['segmenter', 'pose'],
  voice: ['remix head', 'remix my head', 'head remix'],
  create: () => create(true),
};
