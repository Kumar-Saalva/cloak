import type { AirStrings } from '../effects/air-strings/strings';
import type { Drawing } from '../effects/drawing';
import { HandFilter, OneEuro } from '../effects/hands';
import type { SeenHand } from '../effects/pen';
import { Pictures } from '../effects/pictures';
import { NO_NEEDS, type Active, type Needs } from '../effects/runner';
import { OWN } from '../effects/avatar';
import type { PosePoint } from '../effects/types';
import { Compositor, type EffectsInput, type LookInput, type SceneInput } from '../gl/compositor';
import { blankPlate, type Plate } from '../gl/room';
import type { MlClient } from '../ml/client';
import { GAVE_UP } from '../ml/worker-rpc';
import type { MemeStage } from '../memes/stage';
import { debug } from '../shared/debug';
import type {
  ClassMask,
  Expressions,
  GestureHit,
  Mask,
  MaskImage,
  Point,
  Place,
} from '../shared/ml-protocol';
import type { Hud, Mode, Settings, TransitionName } from '../shared/types';
import { buffersOf } from './align';
import { HandSides } from './arms';
import { AvatarFeed } from './avatar-feed';
import { findCloth, tableFromColour, unpackTable } from './cloth';
import { inRoomLight, RoomMatcher } from './exposure';
import { FaceTracker } from './face';
import { CANVAS } from '../ml/painter';
import { addForeign, HandMask } from './hands';
import { grow } from './patches';
import { openIo, type FrameIo } from './io';
import { LOOKS, transitionMs, type Look } from './looks';
import { HandPace, PlaceTrial } from './pace';
import { FrameReader } from './pixels';
import { LOWEST, QualityController } from './quality';
import { proxyTrack, type TrackIdentity } from './track-proxy';
import { Progress } from './transition';
import { Retries, Watchdog } from './watchdog';

/** Input size of the landscape selfie model. */
const MASK_W = 256;
const MASK_H = 144;
/** Input size of the body-part model; the frame is squeezed to fit, which it tolerates. */
const PARTS = 256;
/** Hands are small in frame, so the gesture model gets a larger image. */
const GESTURE_W = 480;
const GESTURE_EVERY = 3;
/** With more of the room known than this there is nothing worth painting. */
const PAINT_BELOW = 0.985;
/** It is painted again when this much more is known, but not before some time has passed. */
const REPAINT_KNOWN = 0.02;
/** Newly seen from one look at the room to the next. */
const STILL_GROWING = 0.004;
const REPAINT_MS = 20_000;
/** The model takes about 60 ms on the graphics chip. Between its answers hands are followed on the CPU. */
const GESTURE_EVERY_FOR_HANDS = 4;
/** Effects that follow the hands have the chip more to themselves. */
const GESTURE_EVERY_FOR_EFFECTS = 2;
/** The body-part model fills integrated graphics for two frames, so it and the gestures take turns. */
const PARTS_EVERY = 4;
const GESTURE_EVERY_WITH_PARTS = 9;
/** Still five times a second, which is enough for a sign that is held. */
const GESTURE_EVERY_WITH_FACE = 6;
/** The body landmarks move smoothly between answers, and share the graphics chip with the hands. */
const POSE_EVERY = 3;
const POSE_EVERY_WITH_OTHERS = 6;
const POSE_W = 384;
const POSE_LOST_MS = 700;
/** When only expressions are watched: every other frame, or every frame of a slow camera, to catch blinks. */
const FACE_EVERY_MS = 50;
/** Hiding keeps up with the clock when frames are slow. */
const LONGEST_HIDING_STEP_MS = 300;
/** Beyond this the "head" that moved was probably a raised arm. */
const MAX_DRIFT = 0.15;
/** Normal inference is ~10 ms; past this the frame goes out without waiting. */
const SEGMENT_TIMEOUT_MS = 150;
/** How long a previous mask may stand in for a missing one before failing open. */
const STALE_MASK_MS = 500;

/** While visible, look at the room on every nth frame: often at first, then only to keep up. */
const LEARN_EVERY = 3;
const LEARN_EVERY_LATER = 10;
const LEARN_FAST_FRAMES = 60 * 30;
/** About 3 seconds. */
const INHERIT_FRAMES = 90;
/** When something fails while the user is hidden, others see the last picture for this long. */
const HOLD_MS = 3000;
/** Shorter than this is not worth a message. */
const TELL_AFTER_MS = 400;
/** How often to work out how much of the room is known, and to copy it in case the graphics chip is reset. */
const SURVEY_MS = 2000;
const COPY_MS = 10_000;
/** Cloak is surer than this of a spot of the room that it has seen. */
const SEEN = 128;
/** With a photo of the room, only check that it still fits. */
const CHECK_EVERY = 15;

/** How far a teleported person lands from where they are. */
const TELEPORT_SHIFT = 0.3;
/** Having to line up the room more often than this means that it does not work. */
const REALIGN = { times: 4, ms: 5000 };
const ALIGN_TIMEOUT_MS = 4000;
const HUD_MS = 400;
/** In pixels of the mask. */
const CLOTH_MARGIN = 18;
/** Refresh of the small room picture, about every second. */
const ROOM_EVERY = 30;

/** What a pipeline needs from the rest of Cloak. */
export interface PipelineHost {
  readonly settings: Settings;
  readonly ml: MlClient;
  readonly mode: Mode;
  /** The transition into the current mode, or out of the last one. */
  readonly transition: TransitionName;
  /** Photo of the empty room. */
  readonly plate: Plate | null;
  readonly capturing: boolean;
  /** Effects that are on, with their settings. */
  readonly effects: Active[];
  readonly drawing: Drawing;
  readonly strings: AirStrings;
  /** Hand signs work while the strings are on. */
  readonly keepsSigns: boolean;
  readonly memes: MemeStage;
  isPrimary(p: VideoPipeline): boolean;
  /** With the first frame, and again when the shape of the picture changes. Returns what is known of this view. */
  onView(p: VideoPipeline, shape: string): Plate | null;
  onCaptureFrame(frame: VideoFrame, mask: Mask): void;
  /** `t`: when the frame was taken, in seconds. */
  onHands(hands: SeenHand[], aspect: number, t: number): void;
  onGestures(hits: GestureHit[], hands: Point[][], aspect: number): void;
  onPose(pose: PosePoint[] | null): void;
  /** Expressions, the calibration or the nudge want to see the face. */
  readonly watchesFace: boolean;
  onFace(e: Expressions | null): void;
  /** The model's numbers, set to the user's own face. */
  calibrated(e: Expressions): Expressions;
  /** How loud the user speaks, 0..1. */
  readonly voiceLevel: number;
  onLearned(p: VideoPipeline, plate: Plate): void;
  /** The view has changed. `room`: what is known of it, lined up with the new view, or null if that failed. */
  onMoved(p: VideoPipeline, room: Plate | null): void;
  /** The user is holding up the cloth to be scanned. */
  readonly scanning: boolean;
  /** A picture is wanted now: without the cloth, or with it. */
  readonly wantsCloth: boolean;
  onClothFrame(image: ImageData, mask: Mask | null): void;
  onAvatarProblem(problem: string): void;
  /** A recogniser has crashed again and again. */
  onGaveUp(what: string): void;
  onHud(hud: Hud): void;
  onBypass(p: VideoPipeline, reason: string | null): void;
  /** Something failed while the user is hidden: others see a still picture, or the user, or all is well again. */
  onCover(p: VideoPipeline, state: 'still' | 'visible' | 'hidden'): void;
  onEnded(p: VideoPipeline): void;
}

interface HandAsk {
  image: ImageData;
  timestamp: number;
  place: Place;
  hands: 1 | 2;
  signs: boolean;
}
/** With and without signs it is another model, and neither waits for the other. */
const laneOf = (job: HandAsk): 'gestures' | 'quick' => (job.signs ? 'gestures' : 'quick');

export class VideoPipeline {
  readonly track: MediaStreamTrack;
  bypassed = false;
  /** Others see the last picture, because something failed while the user is hidden. */
  still = false;
  /** 0..1: how much of the room has been seen. Null with a photo. */
  known: number | null = null;
  fps = 0;
  frameMs = 0;
  private readonly io: FrameIo;
  private readonly progress = new Progress();
  private readonly matcher = new RoomMatcher();
  private readonly watchdog = new Watchdog();
  private readonly quality = new QualityController();
  private readonly hands = new HandMask();
  private readonly pace = new HandPace();
  /** Known once the models are ready. */
  private place: PlaceTrial | null = null;
  private readonly reader = new FrameReader();
  /** Milliseconds that this frame has waited for the models. */
  private waited = 0;
  private readonly pictures: Pictures;
  private readonly face: FaceTracker;
  private readonly avatar: AvatarFeed;
  private faceAt = -Infinity;
  private readonly handFilter = new HandFilter();
  private pose: { points: PosePoint[] | null; at: number } = { points: null, at: 0 };
  private readonly sides = new HandSides();
  private hideHands = false;
  private poseFilters: OneEuro[] = [];
  private compositor: Compositor | null = null;
  /** The room as learned here, used while there is no photo. */
  private learned = blankPlate();
  /** What was learned since, some seconds ago. A reset of the graphics chip wipes its own memory. */
  private copy: { of: Plate; room: Plate } | null = null;
  private surveyed = -Infinity;
  private copied = 0;
  /** The last finished picture of the hidden user. */
  private kept: VideoFrame | null = null;
  private failing: { since: number; told: boolean; seen: boolean } | null = null;
  private lastMask: { mask: Mask; at: number } | null = null;
  private shape: MaskImage | null = null;
  /** The room at the size of the mask, for telling hands from it. */
  private smallRoom: Plate | null = null;
  private cloth: { key: string; table: Uint8Array } | null = null;
  private classes: { mask: ClassMask; head: Point | null } | null = null;
  private realigned: number[] = [];
  /** Where the head was last seen, for popups to keep clear of. */
  private headAt: Point | null = null;
  private lastFrameAt = 0;
  private frames = 0;
  /** Width to height. */
  private view = '';
  private size = { w: 0, h: 0 };
  private fpsWindow = { start: 0, count: 0 };
  private busy = {
    gestures: 0,
    quick: 0,
    classes: false,
    pose: false,
    learning: false,
    aligning: false,
    painting: false,
  };
  /** The share of the room that was known at the last look. */
  private knownBefore = 0;
  /** What was painted last: for which room, how much of it was known, and when. */
  private painted: { of: Plate; known: number; at: number } | null = null;
  private readonly retries = new Retries();
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** Milliseconds per stage, for the debug overlay. */
  private readonly stages = new Map<string, number>();
  private hudAt = 0;
  private mode: Mode;
  /** The look in use. It outlives its mode, so a return fades out what was actually shown. */
  private look: Look = LOOKS.full;
  private readonly style = { strength: 1, tint: 0, refraction: 0, shift: 0 };

  constructor(
    readonly real: MediaStreamTrack,
    requested: MediaTrackConstraints | undefined,
    identity: TrackIdentity | null,
    private readonly host: PipelineHost,
  ) {
    this.io = openIo(real);
    this.track = this.io.track;
    proxyTrack(this.track, real, requested, identity, () => {
      if (host.settings.lockExposure) void this.lockExposure(true);
    });
    this.mode = host.mode;
    this.pictures = new Pictures((request) => host.ml.request('picture', { request }, [], 20_000));
    this.face = new FaceTracker(
      host.ml,
      this.reader,
      (e) => {
        if (host.isPrimary(this)) host.onFace(e);
      },
      (ms) => this.time('face', ms),
      (e) => this.missing('Finding your face', e),
    );
    this.avatar = new AvatarFeed(host.ml, (problem) => host.onAvatarProblem(problem));
    // Reopening the camera while invisible must not flash the user on screen.
    if (host.mode !== 'none') this.progress.value = 1;
    if (host.settings.lockExposure) void this.lockExposure(true);
    debug.live++;
    void this.run();
  }

  /** `fresh` also forgets earlier failures, for a deliberate click. */
  resume(fresh: boolean): void {
    clearTimeout(this.retryTimer);
    if (fresh) this.retries.reset();
    this.retries.resumed(performance.now());
    this.watchdog.reset();
    this.bypassed = false;
    this.host.onBypass(this, null);
  }

  /** Something may fail for a moment without anybody seeing the user. */
  get covered(): boolean {
    return this.kept !== null;
  }

  /** The room as another pipeline or an earlier call knows it. */
  adopt(plate: Plate): void {
    this.learned = plate;
  }

  /** Takes over what a closing pipeline knew, unless this one has had time to learn for itself. */
  inherit(plate: Plate): void {
    if (this.frames < INHERIT_FRAMES) this.learned = plate;
  }

  /** The cloth was held up while Cloak watched, and may be part of what it takes for the room. */
  forgetCloth(table: Uint8Array): void {
    if (!this.compositor) return;
    if (this.host.plate) {
      this.compositor.reloadRoom();
      return;
    }
    const plate = this.compositor.readRoom(this.size.w, this.size.h);
    const small = this.compositor.readRoom(MASK_W, MASK_H);
    const image = {
      data: new Uint8ClampedArray(small.rgba.buffer),
      width: MASK_W,
      height: MASK_H,
    } as ImageData;
    const found = findCloth(image, table, this.host.settings.clothTolerance);
    // What showed around the cloth, such as hair, was the person.
    const near = grow(found, CLOTH_MARGIN);
    for (let y = 0; y < plate.height; y++)
      for (let x = 0; x < plate.width; x++) {
        const u = Math.floor((x * MASK_W) / plate.width);
        const v = Math.floor((y * MASK_H) / plate.height);
        if (near[v * MASK_W + u]) plate.rgba[(y * plate.width + x) * 4 + 3] = 0;
      }
    this.learned = plate;
  }

  /** Forgets what was learned, not the photo. */
  relearn(): void {
    this.learned = blankPlate();
  }

  /** Returns false if the camera offers no such control. */
  async lockExposure(lock: boolean): Promise<boolean> {
    const mode = lock ? 'manual' : 'continuous';
    const can = this.real.getCapabilities() as Record<string, unknown>;
    const wanted = ['exposureMode', 'whiteBalanceMode'].filter((k) =>
      (can[k] as string[] | undefined)?.includes(mode),
    );
    if (!wanted.length) return false;
    const set = Object.fromEntries(wanted.map((k) => [k, mode]));
    return this.real.applyConstraints({ ...this.real.getConstraints(), advanced: [set] }).then(
      () => true,
      () => false,
    );
  }

  private async run(): Promise<void> {
    try {
      for (;;) {
        const frame = await this.io.read();
        if (!frame) break;
        debug.framesOpened++;
        const start = performance.now();
        this.size = { w: frame.displayWidth, h: frame.displayHeight };
        const view = (this.size.w / this.size.h).toFixed(2);
        if (view !== this.view) {
          const known = this.host.onView(this, view);
          this.learned = known ?? (this.view ? blankPlate() : this.learned);
          this.view = view;
        }
        this.frames++;
        const out = await this.guarded(frame, start);
        if (out !== frame) {
          frame.close();
          debug.processed++;
        } else debug.passed++;
        const wanted = await this.io.write(out);
        debug.framesClosed++;
        const now = performance.now();
        this.measure(now, start);
        // Includes the wait to hand the frame over, which is where an overloaded GPU shows.
        if (out !== frame && !this.still) this.judge(now, now - start);
        // Stopped by its last consumer, clones included: only now may the camera light go out.
        if (!wanted) break;
      }
    } catch (e) {
      console.warn('[cloak] pipeline stopped', e);
    } finally {
      clearTimeout(this.retryTimer);
      this.real.stop();
      this.io.close();
      this.keep(null);
      this.pictures.forget();
      if (this.compositor) void this.handOver(this.compositor);
      this.compositor = null;
      debug.live--;
      this.host.onEnded(this);
    }
  }

  /** Steps quality down or up, or lets the hand and body models change places. */
  private judge(now: number, ms: number): void {
    const { host, place, quality } = this;
    if (!place?.running) quality.sample(now, ms, this.waited);
    if (!place || !host.isPrimary(this)) return;
    const uses = this.uses.hands || this.uses.pose;
    const what = `${host.mode} ${host.effects.map((e) => e.id).join(' ')} ${this.uses.hands} ${this.uses.pose}`;
    // Not while somebody writes in the air: opening the other model costs a word or two.
    place.sample(now, ms, uses && quality.slow && !this.uses.pen, what);
  }
  /** Which of the models that can change places ran for the last frame. */
  private uses = { hands: false, pose: false, pen: false };

  /** Meet restarts the camera often; the next pipeline should not have to learn the room again. */
  private async handOver(compositor: Compositor): Promise<void> {
    const { host } = this;
    try {
      if (compositor.lost || host.plate || !host.settings.progressive) return;
      host.onLearned(this, await compositor.readRoomSoon(this.size.w, this.size.h));
    } catch {
      // Then it learns again.
    } finally {
      compositor.dispose();
    }
  }

  /** Never throws: any failure sends the camera frame itself, or for a moment the last picture of a hidden user. */
  private async guarded(frame: VideoFrame, start: number): Promise<VideoFrame> {
    const out = this.bypassed ? frame : await this.attempt(frame, start);
    const hiding = this.host.mode !== 'none';
    if (out === frame && hiding) return this.stillPicture(frame) ?? frame;
    if (this.failing) {
      if (hiding && (this.failing.told || this.failing.seen)) this.host.onCover(this, 'hidden');
      this.failing = null;
    }
    this.still = false;
    this.keep(hiding && this.progress.value > 0 ? out : null);
    return out;
  }

  /** Null when there is none, or it has been shown for long enough. The video must never freeze for longer. */
  private stillPicture(frame: VideoFrame): VideoFrame | null {
    const now = performance.now();
    this.still = false;
    if (!this.kept) return null;
    const failing = (this.failing ??= { since: now, told: false, seen: false });
    const ms = now - failing.since;
    try {
      if (ms < HOLD_MS) {
        const picture = new VideoFrame(this.kept, { timestamp: frame.timestamp });
        this.still = true;
        debug.held++;
        if (ms > TELL_AFTER_MS && !failing.told) {
          failing.told = true;
          this.host.onCover(this, 'still');
        }
        return picture;
      }
    } catch (e) {
      console.warn('[cloak] no still picture', e);
    }
    this.keep(null);
    failing.seen = true;
    this.host.onCover(this, 'visible');
    return null;
  }

  private keep(picture: VideoFrame | null): void {
    this.kept?.close();
    this.kept = picture?.clone() ?? null;
  }

  private async attempt(frame: VideoFrame, start: number): Promise<VideoFrame> {
    let out = frame;
    let error = '';
    try {
      out = await this.process(frame, start);
    } catch (e) {
      error = String(e);
      if (this.compositor?.lost) this.afterReset();
    }
    const now = performance.now();
    if (this.watchdog.sample(now, now - start, !error)) this.trip(error || 'too slow');
    return out;
  }

  /** The graphics chip has forgotten everything, so the room starts again from the last copy. */
  private afterReset(): void {
    this.compositor = null;
    this.painted = null;
    if (this.copy?.of === this.learned) this.learned = this.copy.room;
    this.copy = null;
  }

  /** How much of the room is known, and now and then a copy of it. Neither delays the video. */
  private survey(now: number): void {
    const { compositor, host, learned: of, size } = this;
    if (host.plate || !host.settings.progressive) {
      this.known = null;
      this.copy = null;
      this.painted = null;
      return;
    }
    if (!compositor) return;
    if (this.painted && !host.settings.paintWall) {
      this.painted = null;
      compositor.paintRoom(null, 1);
    }
    const still = (): boolean => this.learned === of && !host.plate;
    if (now - this.surveyed > SURVEY_MS) {
      this.surveyed = now;
      compositor.readRoomSoon(160, 90).then(
        ({ rgba }) => {
          let n = 0;
          for (let i = 3; i < rgba.length; i += 4) if (rgba[i]! > SEEN) n++;
          if (!still()) return;
          this.known = n / (160 * 90);
          if (host.settings.paintWall) this.paintWall(compositor, now);
        },
        () => undefined,
      );
    }
    this.copied ||= now;
    if (now - this.copied > COPY_MS) {
      this.copied = now;
      compositor.readRoomSoon(size.w, size.h).then(
        (room) => {
          if (still()) this.copy = { of, room };
        },
        () => undefined,
      );
    }
  }

  /** Has a model paint the wall behind the user, which is never seen. Until then a plain guess is shown. */
  private paintWall(compositor: Compositor, now: number): void {
    const { host, known, learned: of, painted: last, busy } = this;
    if (busy.painting || known === null || known > PAINT_BELOW || known < 0.3 || !host.ml.ready) return;
    // While the gap still shrinks, waiting makes for a better painting.
    const growing = known - this.knownBefore > STILL_GROWING;
    this.knownBefore = known;
    if (growing) return;
    const again = last?.of === of;
    if (again && (now - last.at < REPAINT_MS || known - last.known < REPAINT_KNOWN)) return;
    busy.painting = true;
    // Noted before it is done: if it fails, trying again at once would only keep the computer busy.
    const painting = (this.painted = { of, known, at: now });
    compositor
      .readRoomSoon(CANVAS, CANVAS)
      .then(({ rgba }) => host.ml.request('paint', { room: rgba }, [rgba.buffer], 90_000))
      .then((picture) => {
        // Meanwhile there may be another room, or it was switched off.
        if (this.painted !== painting || this.learned !== of) return;
        compositor.paintRoom(picture, CANVAS);
        this.time('wall', performance.now() - now);
      })
      .catch((e: unknown) => this.missing('Painting the wall', e))
      .finally(() => (busy.painting = false));
  }

  private trip(reason: string): void {
    this.bypassed = true;
    this.host.onBypass(this, reason);
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      if (this.bypassed) this.resume(false);
    }, this.retries.failed(performance.now()));
  }

  /** Optional models only: the video goes on without them. */
  private missing(what: string, e: unknown): void {
    if (String(e).includes(GAVE_UP)) this.host.onGaveUp(what);
    else console.warn(`[cloak] ${what}`, e);
  }

  private async process(frame: VideoFrame, now: number): Promise<VideoFrame> {
    const { host } = this;
    const { settings } = host;
    const primary = host.isPrimary(this);
    this.followMode();
    const wanted = host.mode !== 'none';
    const active = (wanted || this.progress.value > 0) && (host.plate !== null || settings.progressive);
    const capturing = primary && host.capturing;
    const elapsed = now - this.lastFrameAt;
    const dt = Math.min(100, elapsed);
    this.lastFrameAt = now;
    const needs = this.effectNeeds(dt / 1000);
    this.hideHands = needs.hideHands;
    this.waited = 0;
    const small = (): Promise<ImageData> => this.reader.read(frame, MASK_W, MASK_H);
    if (primary && host.wantsCloth && host.ml.ready) {
      const image = await small();
      const mask = await this.segment(await small(), frame.timestamp, now).catch(() => null);
      this.matcher.observe(image);
      this.matcher.restart();
      host.onClothFrame(inRoomLight(image, this.matcher.update(host.plate ?? this.learned, null)), mask);
    }
    if (host.ml.ready)
      this.place ??= new PlaceTrial(host.ml.where.place, host.ml.where.tried, (place) => {
        host.ml.where = { place, tried: true };
        void host.ml.request('place', { place }, [], 5000).catch(() => undefined);
      });
    // These return as soon as they have their picture of the frame. The answers come later.
    const findHands = active && this.look.finder === 'hands';
    this.uses = {
      hands: findHands || needs.hands || (primary && settings.gestureEnabled),
      pose: needs.pose,
      pen: needs.oneHand || needs.bothHands,
    };
    if (this.uses.hands) await this.detectGestures(frame, now, findHands, needs);
    // On another processor than the person mask, so both work at the same time.
    const looks = needs.face || (primary && host.watchesFace && now - this.faceAt > FACE_EVERY_MS);
    if (looks) this.faceAt = now;
    const { secondaryEvery } = this.quality.quality;
    const face = looks ? await this.face.detect(frame, now, needs.face && secondaryEvery === 1) : null;
    if (needs.pose) await this.detectPose(frame, now, findHands || needs.hands);

    if (!active && !capturing) {
      if (!needs.person) this.lastMask = null;
      this.classes = null;
      this.style.shift = 0;
      if (!needs.any) this.matcher.restart();
      if (!needs.person) await this.watchRoom(frame);
      if (!needs.any) return frame;
    }
    const usesPerson = (active && this.look.person) || needs.person || capturing;
    // While the model loads the frame passes untouched, and the transition waits for it.
    if ((usesPerson || findHands) && !host.ml.ready) return frame;

    const image = usesPerson ? await small() : null;
    const asked = performance.now();
    const mask = image ? await this.segment(image, frame.timestamp, now) : null;
    if (needs.face) await face?.done;
    this.waited = performance.now() - asked;
    if (capturing && mask) host.onCaptureFrame(frame, mask);
    if (!active && !needs.any) return frame;
    // Hands that the gesture model sees must not become part of the room.
    const lastShape = this.shape;
    if (needs.hands && !findHands) this.hands.follow((await small()).data, now);
    this.shape = this.hands.draw(0.3);
    if (active && (!mask || findHands)) {
      const image = await small();
      if (!mask) this.matcher.observe(image);
      if (findHands) {
        this.hands.follow(image.data, now);
        this.shape = this.hands.draw();
        if (this.compositor && this.frames % ROOM_EVERY === 0)
          this.compositor.readRoomSoon(MASK_W, MASK_H).then(
            (room) => (this.smallRoom = room),
            () => undefined,
          );
        if (this.smallRoom)
          this.shape = addForeign(this.shape, image.data, this.smallRoom, this.matcher.fit, lastShape);
      } else if (this.look.finder === 'cloth')
        this.shape = findCloth(
          inRoomLight(image, this.matcher.fit),
          this.clothTable(),
          settings.clothTolerance,
        );
    }
    if (active && this.look.finder === 'classes') await this.findParts(frame, mask);

    // Body parts are unknown until their model has loaded, so the transition waits for that too.
    const ready = this.look.finder !== 'classes' || this.classes !== null;
    const started = this.progress.value > 0;
    if (ready) {
      const step = wanted ? Math.min(LONGEST_HIDING_STEP_MS, elapsed) : dt;
      this.progress.advance(wanted, step, transitionMs(host.transition, settings));
    }
    this.blendStyle(started ? Math.min(1, dt / 200) : 1, mask);

    const compositor = (this.compositor ??= new Compositor());
    const before = performance.now();
    const scene = this.scene(frame, mask, host.plate ?? this.learned);
    // Without a mode the room is only watched, which is enough on some frames.
    if (!active)
      Object.assign(scene, { region: 'person', learn: scene.learn && this.frames % LEARN_EVERY === 0 });
    const look: LookInput = {
      transition: host.transition,
      progress: this.progress.value,
      ...this.style,
      timeS: now / 1000,
      dilatePx: settings.dilatePx,
      featherPx: settings.featherPx,
    };
    const canvas = compositor.render(scene, look, this.effects(needs, mask, now, dt));
    if (compositor.lost) throw new Error('WebGL context lost');
    const out = new VideoFrame(canvas, { timestamp: frame.timestamp, alpha: 'discard' });
    this.time('picture', performance.now() - before);
    this.checkRoom();
    this.survey(now);
    if (primary && settings.hudEnabled) this.showHud(now, mask);
    return out;
  }

  /** Starts and stops effects, and tells what this frame needs for them. */
  private effectNeeds(dt: number): Needs {
    const { host } = this;
    const { effects } = host;
    const idle = NO_NEEDS;
    if (!effects.length && !this.compositor) return idle;
    if (effects.length || host.memes.busy) this.compositor ??= new Compositor();
    const needs = this.compositor?.effects.update(effects, dt) ?? idle;
    needs.any ||= host.memes.busy;
    // While the models load, effects that need the person wait, and the others start.
    return host.ml.ready || !needs.person ? needs : idle;
  }

  private effects(needs: Needs, mask: Mask | null, now: number, dt: number): EffectsInput | null {
    if (!needs.any) return null;
    const { host } = this;
    const { memes } = host;
    if (this.headAt) memes.head = this.headAt;
    const seconds = dt / 1000;
    const { visible, shift } = this.presence();
    return {
      cut: needs.person,
      clean: needs.clean,
      mask,
      hands: needs.hands
        ? this.handFilter.next(this.hands.landmarks(), seconds).map((points) => ({ points }))
        : [],
      found: this.sides.found(performance.now()),
      drawing: host.drawing,
      strings: host.strings,
      pose: needs.pose ? this.smoothPose(now, seconds) : null,
      face: needs.face
        ? this.face.current(this.size.w / this.size.h, now, seconds, visible, shift, (e) =>
            host.calibrated(e),
          )
        : null,
      visible,
      voice: host.voiceLevel,
      avatar: (pose) => {
        const own = pose.avatar === OWN ? host.settings.avatarId : pose.avatar;
        return this.avatar.next({ ...pose, avatar: own }, this.size, now);
      },
      timeS: now / 1000,
      dt: seconds,
      particles: this.quality.quality.particles,
      pictures: this.pictures,
      backdropId: host.settings.backdropId,
      popups: memes.busy ? (f) => memes.render(f, now / 1000) : null,
    };
  }

  /** How far the face is visible, and how far to the side it is drawn, in fractions of the width. */
  private presence(): { visible: number; shift: number } {
    const { region } = this.look;
    const { transition } = this.host;
    const k = this.progress.value;
    if (k === 0 || (region !== 'person' && region !== 'head')) return { visible: 1, shift: 0 };
    if (this.style.shift)
      return { visible: Math.min(1, Math.abs(k - 0.5) * 4), shift: k > 0.5 ? this.style.shift : 0 };
    // While somebody walks through a portal, nothing is drawn on them.
    const hidden =
      transition === 'portal'
        ? Number(k > 0.001)
        : Math.min(1, k * 1.6) ** 2 * (3 - 2 * Math.min(1, k * 1.6));
    return { visible: 1 - hidden * this.style.strength, shift: 0 };
  }

  private smoothPose(now: number, dt: number): PosePoint[] | null {
    const { points, at } = this.pose;
    if (!points || now - at > POSE_LOST_MS) {
      this.poseFilters = [];
      return null;
    }
    const next = (i: number, v: number): number => (this.poseFilters[i] ??= new OneEuro(2, 8)).next(v, dt);
    return points.map((p, i) => ({ x: next(i * 2, p.x), y: next(i * 2 + 1, p.y), visible: p.visible }));
  }

  /** Picks up mode changes and chooses the starting point of the transition. */
  private followMode(): void {
    const { mode } = this.host;
    if (mode === this.mode) return;
    // Already gone: skip the first flash and only reappear elsewhere.
    if (mode === 'teleport' && this.progress.value > 0.4) this.progress.value = 0.4;
    // Kept while returning, so the person blinks back from where they appeared.
    if (mode !== 'none') this.style.shift = 0;
    this.mode = mode;
    if (mode !== 'none') this.look = LOOKS[mode];
  }

  /** Worked out again only when the setting changes. */
  private clothTable(): Uint8Array {
    const { clothTable: packed, clothColour } = this.host.settings;
    const key = packed || clothColour;
    if (this.cloth?.key !== key)
      this.cloth = { key, table: (packed && unpackTable(packed)) || tableFromColour(clothColour) };
    return this.cloth.table;
  }

  private blendStyle(k: number, mask: Mask | null): void {
    const { look, style } = this;
    style.strength += (look.strength(this.host.settings) - style.strength) * k;
    style.tint += (look.tint - style.tint) * k;
    style.refraction += (look.refraction - style.refraction) * k;
    // Towards the emptier side, and then fixed until the next teleport.
    if (this.mode === 'teleport' && !style.shift && mask)
      style.shift = (mask.left + mask.right) / 2 > 0.5 ? -TELEPORT_SHIFT : TELEPORT_SHIFT;
  }

  private scene(frame: VideoFrame, mask: Mask | null, plate: Plate, frames = 1): SceneInput {
    const { settings } = this.host;
    const fit = this.matcher.update(plate, mask, frames);
    return {
      frame,
      mask,
      classes: this.classes?.mask ?? null,
      drift: this.drift(mask),
      hideHands: this.hideHands,
      shape: this.shape,
      plate,
      fit,
      region: this.look.region,
      // Without a mask Cloak cannot tell the person from the room.
      learn: mask !== null && settings.progressive && !this.matcher.paused,
      frames,
      margin: this.look.finder === 'cloth' ? 5 : 3,
      astray: this.matcher.paused,
      rush: this.matcher.rushing,
      quality: this.quality.quality,
    };
  }

  /** Body parts are found less often than the person, so they are moved along with the head. */
  private drift(mask: Mask | null): Point {
    const [now, then] = [mask?.head, this.classes?.head];
    if (!now || !then) return [0, 0];
    const by: Point = [now[0] - then[0], now[1] - then[1]];
    return Math.hypot(...by) < MAX_DRIFT ? by : [0, 0];
  }

  /** While visible: learns the room, or checks that the photo still fits, without delaying the video. */
  private async watchRoom(frame: VideoFrame): Promise<void> {
    const { host } = this;
    // A cloth held still for the scan must not become part of the room.
    if (this.busy.learning || !host.ml.ready || !host.settings.progressive || host.scanning) return;
    // Something is changing, so look closely.
    const every =
      this.matcher.rushing || this.matcher.paused
        ? LEARN_EVERY
        : host.plate
          ? CHECK_EVERY
          : this.frames < LEARN_FAST_FRAMES
            ? LEARN_EVERY
            : LEARN_EVERY_LATER;
    if (this.frames % every) return;
    this.busy.learning = true;
    const copy = frame.clone();
    const now = performance.now();
    const image = await this.reader.read(frame, MASK_W, MASK_H).catch(() => null);
    if (!image) {
      copy.close();
      this.busy.learning = false;
      return;
    }
    this.segment(image, copy.timestamp, now)
      .then((mask) => {
        if (this.mode !== 'none' || this.track.readyState === 'ended') return;
        this.compositor ??= new Compositor();
        this.hands.follow(null, now);
        this.shape = this.hands.draw(0.3);
        this.compositor.learn({
          ...this.scene(copy, mask, host.plate ?? this.learned, every),
          region: 'person',
        });
        this.checkRoom();
        this.survey(now);
        if (host.isPrimary(this) && host.settings.hudEnabled) this.showHud(now, mask);
      })
      .catch(() => {
        // Optional work: if it matters, the same failure shows up once an effect is on.
        if (this.compositor?.lost) this.afterReset();
      })
      .finally(() => {
        copy.close();
        this.busy.learning = false;
      });
  }

  private checkRoom(): void {
    const { moved, resting } = this.matcher;
    if (!(moved || resting) || !this.host.settings.progressive) return;
    if (this.busy.aligning) return;
    const { compositor, lastMask } = this;
    const now = performance.now();
    this.realigned = this.realigned.filter((t) => now - t < REALIGN.ms);
    // While visible there is no mask from this frame, but the last one is recent enough.
    if (compositor && lastMask && this.realigned.length < REALIGN.times) {
      this.realigned.push(now);
      void this.realign(compositor, lastMask.mask);
    } else if (moved) this.moveTo(null);
  }

  /** Lines the room picture up with the new view. The video goes on meanwhile. */
  private async realign(compositor: Compositor, mask: Mask): Promise<void> {
    const { host, learned, matcher, size } = this;
    const { plate } = host;
    this.busy.aligning = true;
    try {
      const live = matcher.view(mask);
      const room = await compositor.readRoomSoon(size.w, size.h);
      const fitted = await host.ml.request(
        'align',
        { live, room },
        [...buffersOf(live), room.rgba.buffer],
        ALIGN_TIMEOUT_MS,
      );
      // Meanwhile there may be another picture, or the view may fit again.
      if (this.learned !== learned || host.plate !== plate || !matcher.paused) return;
      // Nothing has moved: somebody holds something up.
      if (fitted === 'same') matcher.ignore();
      else if (fitted) {
        const lined = { ...fitted, captured: false };
        matcher.realigned(lined);
        this.moveTo(lined);
        // It may be too early to give up on the room.
      } else if (matcher.moved) this.moveTo(null);
    } catch (e) {
      console.warn('[cloak] lining up the room', e);
    } finally {
      this.busy.aligning = false;
    }
  }

  private moveTo(room: Plate | null): void {
    this.learned = room ?? blankPlate();
    this.host.onMoved(this, room);
  }

  /** `timestamp`: of the frame, in microseconds. */
  private async segment(image: ImageData, timestamp: number, now: number): Promise<Mask> {
    try {
      this.matcher.observe(image);
      const mask = await this.host.ml.request(
        'segment',
        { image, timestamp: timestamp / 1000 },
        [image.data.buffer],
        SEGMENT_TIMEOUT_MS,
      );
      this.lastMask = { mask, at: now };
      if (mask.head) this.headAt = mask.head;
      this.time('person', performance.now() - now);
      return mask;
    } catch (e) {
      // One lost result must not flash the hidden person for a frame.
      if (this.lastMask && now - this.lastMask.at < STALE_MASK_MS) return this.lastMask.mask;
      throw e;
    }
  }

  private async findParts(frame: VideoFrame, mask: Mask | null): Promise<void> {
    if (this.busy.classes || this.frames % (PARTS_EVERY * this.quality.quality.secondaryEvery)) return;
    const start = performance.now();
    const image = await this.reader.read(frame, PARTS, PARTS);
    this.busy.classes = true;
    // The first answer waits for a 16 MB model to load.
    this.host.ml
      .request('classes', { image, timestamp: frame.timestamp / 1000 }, [image.data.buffer], 20_000)
      .then((classes) => {
        this.classes = { mask: classes, head: mask?.head ?? null };
        this.time('body parts', performance.now() - start);
      })
      .catch((e: unknown) => this.missing('Finding heads and clothes', e))
      .finally(() => {
        this.busy.classes = false;
      });
  }

  private async detectPose(frame: VideoFrame, now: number, withHands: boolean): Promise<void> {
    const every = (withHands ? POSE_EVERY_WITH_OTHERS : POSE_EVERY) * this.quality.quality.secondaryEvery;
    // One frame after the hands had their turn.
    if (this.busy.pose || !this.place || this.frames % every !== 1) return;
    const h = Math.round((POSE_W * frame.displayHeight) / frame.displayWidth);
    const image = await this.reader.read(frame, POSE_W, h);
    this.busy.pose = true;
    const { place } = this.place;
    this.host.ml
      .request('pose', { image, timestamp: frame.timestamp / 1000, place }, [image.data.buffer], 20_000)
      .then((points) => {
        this.time('body landmarks', performance.now() - now);
        if (points) this.pose = { points, at: performance.now() };
        if (this.host.isPrimary(this)) this.host.onPose(points);
      })
      .catch((e: unknown) => this.missing('Finding your body', e))
      .finally(() => {
        this.busy.pose = false;
      });
  }

  private async detectGestures(
    frame: VideoFrame,
    now: number,
    forMode: boolean,
    needs: Needs,
  ): Promise<void> {
    const keen = needs.oneHand || needs.bothHands;
    if (!needs.bothHands) this.nextHands = null;
    // While drawing, the next frame waits at the model, which is then never idle. While playing it waits here, so
    // that a newer one can take its place: what matters then is how soon the answer comes.
    if (
      (!needs.bothHands && this.busy.gestures > (needs.oneHand ? 1 : 0)) ||
      !this.place ||
      !this.host.ml.ready
    )
      return;
    const every = forMode
      ? GESTURE_EVERY_FOR_HANDS
      : keen
        ? 1
        : needs.hands
          ? GESTURE_EVERY_FOR_EFFECTS
          : this.mode !== 'none' && this.look.finder === 'classes'
            ? GESTURE_EVERY_WITH_PARTS
            : needs.face
              ? GESTURE_EVERY_WITH_FACE
              : GESTURE_EVERY;
    // A hand to be hidden must be found at once, and then not lost.
    if (forMode ? this.frames % every : !this.gestureDue(now, every, needs)) return;
    const size = this.size;
    const h = Math.round((GESTURE_W * frame.displayHeight) / frame.displayWidth);
    const image = await this.reader.read(frame, GESTURE_W, h);
    const signs = !needs.bothHands || this.host.keepsSigns;
    const job = {
      image,
      timestamp: frame.timestamp / 1000,
      place: signs ? this.place.place : this.quickPlace(),
      hands: needs.oneHand && !forMode ? 1 : 2,
      signs,
    } as const;
    const ask = (): void => this.askHands(job, now, size.w / size.h);
    if (needs.bothHands && this.busy[laneOf(job)]) this.nextHands = ask;
    else ask();
  }

  private quick: Place | null = null;
  /**
   * For playing, the graphics chip is worth it: it takes half as long, and does not slow down on battery. But
   * loading the model there can hold up the video, which must not happen while the user is hidden.
   */
  private quickPlace(): Place {
    if (this.host.mode === 'none' && !this.progress.value) this.quick = 'GPU';
    return (this.quick ??= 'CPU');
  }

  /** Asks for the newest frame, once the model has answered. */
  private nextHands: (() => void) | null = null;

  private askHands(job: HandAsk, now: number, aspect: number): void {
    const lane = laneOf(job);
    this.busy[lane]++;
    // Optional feature: failures are ignored and never count against the video.
    this.host.ml
      .request('gesture', job, [job.image.data.buffer], 10_000)
      .then(({ hits, hands, world, sides }) => {
        const { host } = this;
        if (hands.length) this.pace.found(performance.now());
        this.hands.update(hands, now);
        this.sides.update({ hands, world, sides }, this.size.w / this.size.h, performance.now());
        this.time('hands', performance.now() - now);
        if (!host.isPrimary(this)) return;
        const seen = hands.map((points, i) => ({ points, world: world[i] ?? [] }));
        host.onHands(seen, aspect, now / 1000);
        if (host.settings.gestureEnabled) host.onGestures(hits, hands, aspect);
      })
      .catch((e: unknown) => this.missing('Finding your hands', e))
      .finally(() => {
        this.busy[lane]--;
        const next = this.nextHands;
        this.nextHands = null;
        next?.();
      });
  }

  private gestureDue(now: number, every: number, { hands, oneHand, bothHands, hideHands }: Needs): boolean {
    // Writing survives with every second frame, but loses corners and ends with fewer. A waving hand that has to
    // be covered gets lost with every fourth, and is then seen.
    const most = hands && hideHands ? 1 : oneHand || bothHands ? 2 : Infinity;
    const slower = Math.min(this.quality.quality.secondaryEvery, most);
    return this.pace.due(now, this.frames, every * slower, hands);
  }

  // --- Measuring ------------------------------------------------------------------------------

  private time(stage: string, ms: number): void {
    const before = this.stages.get(stage) ?? ms;
    this.stages.set(stage, before + (ms - before) * 0.1);
  }

  private showHud(now: number, mask: Mask | null): void {
    if (now - this.hudAt < HUD_MS) return;
    this.hudAt = now;
    const { quality, resolution, particles } = { quality: this.quality.level, ...this.quality.quality };
    const room = this.compositor?.readRoom(160, 90);
    const picture = (m: MaskImage | undefined | null): MaskImage | null =>
      m ? { data: m.data, width: m.width, height: m.height } : null;
    this.host.onHud({
      lines: [
        `${this.fps.toFixed(0)} fps, ${this.frameMs.toFixed(1)} ms per frame`,
        ...[...this.stages].map(([name, ms]) => `${name}: ${ms.toFixed(1)} ms`),
        `quality: ${quality === 0 ? 'full' : `reduced (step ${quality} of ${LOWEST})`}`,
        `hands and body on the ${this.place?.place === 'CPU' ? 'processor' : 'graphics chip'}`,
        `picture ${Math.round(resolution * 100)}%, particles ${Math.round(particles * 100)}%`,
        `light: gain ${this.matcher.fit.gain.map((g) => g.toFixed(2)).join(' ')}`,
      ],
      mask: picture(mask),
      room: picture(room && { ...room, data: room.rgba }),
    });
  }

  private measure(now: number, start: number): void {
    this.frameMs += (now - start - this.frameMs) * 0.1;
    const w = this.fpsWindow;
    w.count++;
    if (now - w.start >= 1000) {
      this.fps = w.start ? (w.count * 1000) / (now - w.start) : 0;
      this.fpsWindow = { start: now, count: 0 };
    }
  }
}
