import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withDefaults, byId } from '../../src/effects';
import { GAVE_UP, WorkerClient, type ImageJob } from '../../src/ml/worker-rpc';
import type { MlClient } from '../../src/ml/client';
import { AvatarFeed } from '../../src/pipeline/avatar-feed';
import { EffectSet } from '../../src/pipeline/effect-set';
import { proxyTrack } from '../../src/pipeline/track-proxy';
import { Retries } from '../../src/pipeline/watchdog';
import { importSettings } from '../../src/state/backup';
import { MicReader } from '../../src/triggers/mic-reader';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('trying again after a failure', () => {
  it('never ends, and starts over after five good minutes', () => {
    const r = new Retries();
    let now = 0;
    const waits = Array.from({ length: 6 }, () => {
      const wait = r.failed(now);
      now += wait;
      r.resumed(now);
      now += 4000;
      return wait / 1000;
    });
    expect(waits).toEqual([10, 20, 40, 60, 60, 60]);
    expect(r.failed(now + 5 * 60_000)).toBe(10_000);
    r.resumed(now + 5 * 60_000);
    expect(r.failed(now + 5 * 60_000)).toBe(20_000);
    r.reset();
    expect(r.failed(now + 5 * 60_000)).toBe(10_000);
  });
});

describe('a worker that dies', () => {
  class FakeWorker {
    static all: FakeWorker[] = [];
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror: ((e: { message: string }) => void) | null = null;
    ended = false;
    asked: number[] = [];
    how: 'answer' | 'silent' | 'fail' | 'user' = 'answer';
    constructor() {
      FakeWorker.all.push(this);
    }
    postMessage(job: { id: number }): void {
      this.asked.push(job.id);
      const reply = {
        answer: { id: job.id, result: job.id * 2 },
        fail: { id: job.id, error: 'Aborted', asked: false },
        user: { id: job.id, error: 'your file', asked: true },
        silent: null,
      }[this.how];
      if (reply) setTimeout(() => !this.ended && this.onmessage?.({ data: reply }), 10);
    }
    terminate(): void {
      this.ended = true;
    }
  }
  let id = 0;
  const make = () => {
    FakeWorker.all = [];
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const client = new WorkerClient<ImageJob, number>(() => new FakeWorker() as unknown as Worker);
    const ask = async (ms = 50): Promise<number | string> => {
      const answer = client
        .run({ id: ++id, image: {} as ImageData, timestamp: 0 }, [])
        .catch((e: unknown) => String(e));
      await vi.advanceTimersByTimeAsync(ms);
      return answer;
    };
    return { ask, last: () => FakeWorker.all.at(-1)! };
  };

  it('is replaced when it stops answering', async () => {
    const { ask, last } = make();
    expect(await ask()).toBe(id * 2);
    last().how = 'silent';
    expect(await ask(3100)).toMatch(/no answer/);
    expect(last().ended).toBe(true);
    expect(await ask()).toBe(id * 2);
    expect(FakeWorker.all).toHaveLength(2);
  });
  it('has time to load', async () => {
    const { ask, last } = make();
    const first = ask(20_000);
    last().how = 'silent';
    setTimeout(() => last().onmessage?.({ data: { id, result: 7 } }), 19_000);
    // The first answer comes at once here, so ask for one that waits.
    await first;
    expect(FakeWorker.all).toHaveLength(1);
  });
  it('is replaced after three errors in a row, unless the user has to do something', async () => {
    const { ask, last } = make();
    await ask();
    last().how = 'user';
    for (let i = 0; i < 6; i++) expect(await ask()).toMatch(/your file/);
    expect(FakeWorker.all).toHaveLength(1);
    last().how = 'fail';
    for (let i = 0; i < 3; i++) await ask();
    expect(last().ended).toBe(true);
    expect(await ask()).toBe(id * 2);
  });
  it('gives up after some new ones, and tries again after ten minutes', async () => {
    const { ask, last } = make();
    for (let i = 0; i < 4; i++) {
      await ask();
      last().onerror?.({ message: 'crash' });
    }
    expect(await ask()).toContain(GAVE_UP);
    expect(FakeWorker.all).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(await ask()).toBe(id * 2);
  });
});

describe('a microphone that ends', () => {
  it('is opened again, with one message while there is none', async () => {
    // Each microphone gives one block of sound and then waits for its end.
    const tracks: { end: () => void; stop: () => void }[] = [];
    vi.stubGlobal(
      'MediaStreamTrackProcessor',
      class {
        readable: { getReader: () => { read: () => Promise<unknown> } };
        constructor({ track }: { track: { block: unknown[]; ended: Promise<unknown> } }) {
          this.readable = {
            getReader: () => ({
              read: () => (track.block.length ? Promise.resolve({ value: track.block.pop() }) : track.ended),
            }),
          };
        }
      },
    );
    let there = true;
    let [opened, heard, problems] = [0, 0, 0];
    const reader = new MicReader(
      () => {
        if (!there) return Promise.reject(new Error('none'));
        let end = (): void => undefined;
        const ended = new Promise((r) => (end = () => r({ done: true })));
        const block = [{ numberOfFrames: 4, sampleRate: 48_000, copyTo: () => 0, close: () => 0 }];
        const track = { block, ended, end, stop: () => end() };
        tracks.push(track);
        return Promise.resolve(track as unknown as MediaStreamTrack);
      },
      () => (samples, rate) => {
        expect([samples.length, rate]).toEqual([4, 48_000]);
        heard++;
      },
      () => opened++,
      () => problems++,
    );
    reader.start();
    await vi.advanceTimersByTimeAsync(10);
    expect([opened, heard]).toEqual([1, 1]);
    tracks[0]!.end();
    await vi.advanceTimersByTimeAsync(1100);
    expect([opened, heard, problems]).toEqual([2, 2, 0]);
    there = false;
    tracks[1]!.end();
    await vi.advanceTimersByTimeAsync(60_000);
    expect([opened, problems]).toEqual([2, 1]);
    there = true;
    await vi.advanceTimersByTimeAsync(10_000);
    expect([opened, problems]).toEqual([3, 1]);
    reader.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(opened).toBe(3);
  });
});

it('an avatar that cannot be shown is reported once', async () => {
  const problems: string[] = [];
  let works = false;
  const ml = {
    ready: true,
    request: () => (works ? Promise.resolve({ width: 1, height: 1 }) : Promise.reject(new Error('bad file'))),
  } as unknown as MlClient;
  const feed = new AvatarFeed(ml, (p) => problems.push(p));
  const run = async (avatar: string, s: number): Promise<void> => {
    for (let t = 0; t < s * 1000; t += 100) {
      feed.next({ avatar } as Parameters<AvatarFeed['next']>[0], { w: 1280, h: 720 }, performance.now());
      await vi.advanceTimersByTimeAsync(100);
    }
  };
  await run('a', 24);
  expect(problems).toHaveLength(1);
  await run('b', 12);
  expect(problems).toHaveLength(2);
  works = true;
  await run('b', 12);
  works = false;
  await run('b', 12);
  expect(problems).toHaveLength(3);
});

it('a countdown knows its age, whatever the camera does', () => {
  let now = 5000;
  const set = new EffectSet(() => now);
  set.start('timer');
  now += 12_500;
  expect(set.age('timer')).toBe(12.5);
  set.start('timer');
  expect(set.age('timer')).toBe(0);
  expect(set.age('fog')).toBe(0);
});

it('Cloak hears when Meet has changed the camera', async () => {
  const real = {
    addEventListener: () => undefined,
    applyConstraints: vi.fn(() => Promise.resolve()),
  } as unknown as MediaStreamTrack;
  const out = {} as MediaStreamTrack;
  const changed = vi.fn();
  proxyTrack(out, real, undefined, { label: 'x', deviceId: 'x', groupId: 'x' }, changed);
  await out.applyConstraints({ deviceId: 'x', width: 640 });
  expect(real.applyConstraints).toHaveBeenCalledWith({ width: 640 });
  expect(changed).toHaveBeenCalledOnce();
});

it('impossible numbers in a settings file are brought into range', () => {
  const settings = { fadeMs: 1e9, dilatePx: -5, memeCooldownS: 2, snapSensitivity: 7 };
  expect(importSettings(JSON.stringify({ app: 'cloak-settings', settings })).patch).toEqual({
    fadeMs: 2000,
    dilatePx: 0,
    memeCooldownS: 2,
    snapSensitivity: 1,
  });
  const pen = byId('draw')!;
  expect(withDefaults(pen, { pen: 900 }).pen).toBe(20);
  expect(withDefaults(pen, { pen: NaN }).pen).toBe(8);
});
