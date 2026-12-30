import type { Plate } from '../gl/room';
import type { Grey } from '../pipeline/align';
import type { Place, SnapQuestion } from '../shared/ml-protocol';

/** Jobs for models that run in workers, so a slow pass never delays the per-frame segmentation. */
interface Job {
  id: number;
}
export interface ImageJob extends Job {
  image: ImageData;
  timestamp: number;
}
export interface PlacedJob extends ImageJob {
  place: Place;
}
export interface HandJob extends PlacedJob {
  /** How many to look for. */
  hands: 1 | 2;
  /** Whether to name their signs too, which takes longer. */
  signs: boolean;
}

export type SnapJob = Job & SnapQuestion;
export interface AlignJob extends Job {
  live: Grey;
  room: Plate;
}
export interface PaintJob extends Job {
  /** 512x512, alpha = how well each place is known. */
  room: Uint8Array<ArrayBuffer>;
}
type Reply<T> = { id: number; result: T } | { id: number; error: string; asked: boolean };

/** Something is wrong with what the user chose, not with the worker. */
export class UserProblem extends Error {}

/**
 * MediaPipe takes its loader from a global, and removes it after use. The browser runs a script only once, so for a
 * second model in the same worker it would be missing.
 */
export function keepLoader(scope: object = globalThis): void {
  if (Object.getOwnPropertyDescriptor(scope, 'ModuleFactory')?.set) return;
  let factory: unknown;
  Object.defineProperty(scope, 'ModuleFactory', {
    configurable: true,
    get: () => factory,
    set: (f: unknown) => {
      if (f) factory = f;
    },
  });
}

/** One after the other, since they share that global. */
let opening: Promise<unknown> = Promise.resolve();
function inTurn<T>(open: () => Promise<T>): Promise<T> {
  tell({ loading: 1 });
  const opened = opening.then(open).finally(() => tell({ loading: -1 }));
  opening = opened.catch(() => undefined);
  return opened;
}
/** Loading keeps a worker silent for seconds, which must not pass for a crash. */
interface Loading {
  loading: 1 | -1;
}
const tell = (m: Loading): void => {
  if ('WorkerGlobalScope' in globalThis) self.postMessage(m);
};

/** Keeps a model where it is wanted. When that changes, the old one goes on until the new one is there. */
export function atPlace<M extends { close(): void }>(
  open: (place: Place) => Promise<M>,
): (place: Place) => Promise<M> {
  keepLoader();
  interface Opened {
    place: Place;
    model: Promise<M>;
  }
  let known: Opened | null = null;
  let next: Opened | null = null;
  const close = (o: Opened): void =>
    void o.model.then(
      (m) => m.close(),
      () => undefined,
    );
  // Not every computer can run every model on its graphics chip.
  const start = (place: Place): Opened => ({
    place,
    model: inTurn(() => open(place)).catch((e: unknown) => {
      if (place === 'CPU') throw e;
      return inTurn(() => open('CPU'));
    }),
  });
  return (place) => {
    if (next && next.place !== place) {
      close(next);
      next = null;
    }
    if (!known || known.place === place) return (known ??= start(place)).model;
    if (!next) {
      const opened = (next = start(place));
      opened.model.then(
        () => {
          if (next !== opened) return;
          if (known) close(known);
          [known, next] = [opened, null];
        },
        // The old one is still good.
        () => undefined,
      );
    }
    return known.model;
  };
}

export function serve<J extends Job, T>(
  ready: Promise<(job: J) => T | Promise<T>>,
  /** Buffers in the result that are handed over rather than copied. */
  give: (result: T) => Transferable[] = () => [],
): void {
  const answer = async (job: J): Promise<void> => {
    const { id } = job;
    let reply: Reply<T>;
    let transfer: Transferable[] = [];
    try {
      const result = await (await ready)(job);
      reply = { id, result };
      transfer = give(result);
    } catch (e) {
      reply = { id, error: String(e), asked: e instanceof UserProblem };
    }
    self.postMessage(reply, { transfer });
  };
  self.addEventListener('message', ({ data }: MessageEvent<J>) => void answer(data));
}

/** Loading a model takes seconds. After that, one that is silent for so long twice in a row is dead. */
const LOAD_MS = 30_000;
const SILENT_MS = 1500;
/** So many errors in a row mean that it will not get better by itself. */
const ERRORS = 3;
/** A worker is started again this often. Then something is wrong that a new one does not cure. */
const RESTARTS = 3;
const FORGET_MS = 10 * 60_000;
/** Part of the error that every job gets from then on. */
export const GAVE_UP = 'gave up';

/** Starts the worker on first use, since many people never need its model, and again when it dies. */
export class WorkerClient<J extends Job, T> {
  private worker: Worker | null = null;
  private readonly jobs = new Map<number, { resolve(r: T): void; reject(e: Error): void }>();
  /** It has answered before. */
  private warm = false;
  /** So many models are being loaded. */
  private loading = 0;
  private silent = 0;
  private errors = 0;
  private deaths: number[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly start: () => Worker,
    private readonly silentMs = SILENT_MS,
  ) {}

  run(job: J, transfer: Transferable[]): Promise<T> {
    const now = performance.now();
    this.deaths = this.deaths.filter((t) => now - t < FORGET_MS);
    if (!this.worker && this.deaths.length > RESTARTS)
      return Promise.reject(new Error(`${GAVE_UP} after ${this.deaths.length} failures`));
    const worker = (this.worker ??= this.launch());
    return new Promise((resolve, reject) => {
      this.jobs.set(job.id, { resolve, reject });
      if (this.jobs.size === 1) this.watch();
      worker.postMessage(job, transfer);
    });
  }

  /** Gives back the memory. The next job starts the worker again. */
  rest(): void {
    if (this.jobs.size) return;
    clearTimeout(this.timer);
    this.worker?.terminate();
    this.worker = null;
  }

  private launch(): Worker {
    const worker = this.start();
    this.warm = false;
    this.silent = this.errors = this.loading = 0;
    worker.onmessage = ({ data }: MessageEvent<Reply<T> | Loading>) => {
      if ('loading' in data) {
        this.loading += data.loading;
        this.silent = 0;
        return this.watch();
      }
      const job = this.jobs.get(data.id);
      this.jobs.delete(data.id);
      this.silent = 0;
      this.watch();
      if (!('error' in data)) {
        this.warm = true;
        this.errors = 0;
        job?.resolve(data.result);
        return;
      }
      job?.reject(new Error(data.error));
      if (!data.asked && ++this.errors >= ERRORS) this.end(data.error);
    };
    worker.onerror = (e) => this.end(e.message);
    return worker;
  }

  /** Waits twice, because after the computer has slept the timer may come before the answer. */
  private watch(): void {
    clearTimeout(this.timer);
    if (!this.jobs.size) return;
    this.timer = setTimeout(
      () => {
        if (++this.silent < 2) this.watch();
        else this.end('no answer');
      },
      this.warm && !this.loading ? this.silentMs : LOAD_MS,
    );
  }

  private end(why: string): void {
    console.error('[cloak] worker failed:', why);
    clearTimeout(this.timer);
    this.worker?.terminate();
    this.worker = null;
    this.deaths.push(performance.now());
    const jobs = [...this.jobs.values()];
    this.jobs.clear();
    for (const { reject } of jobs) reject(new Error(`the worker failed: ${why}`));
  }
}
