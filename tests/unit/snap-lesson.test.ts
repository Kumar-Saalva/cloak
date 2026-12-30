import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GENERAL, labelsOf, learn, rawScore, usable } from '../../src/ml/snap-teacher';
import type { LessonState, SnapLesson, SnapSound } from '../../src/shared/snap-lesson';
import { LESSON_AT } from '../../src/triggers/snap';
import { NOISE_S, SNAPS, SnapTeacher } from '../../src/triggers/snap-teacher';
import general from '../../src/ml/snap-weights.json';
import { rng } from '../snap-sample';

const r = rng(5);
/** A sound with these labels, give or take, and an ordinary shape, moved a little at some places. */
const sound = (labels: Record<string, number>, shape: Record<number, number> = {}): SnapSound => ({
  labels: labelsOf(new Map(Object.entries(labels).map(([k, v]) => [k, v * (0.8 + 0.4 * r())]))),
  shape: general.shape.map(([mean = 0], i) => mean + (shape[i] ?? 0) + (r() - 0.5) * 0.1),
  strict: true,
});
const five = (make: () => SnapSound): SnapSound[] => Array.from({ length: 5 }, make);
/** Heard as a tap on wood, which the general weights take for no snap. */
const dull = (): SnapSound => sound({ Tap: 0.3, 'Wood block': 0.3, Tick: 0.2 });
const clear = (): SnapSound => sound({ 'Finger snapping': 0.9 });
const count = (list: SnapSound[], w = GENERAL): number =>
  list.filter((s) => rawScore(s, w) >= LESSON_AT).length;

describe('learning a snap', () => {
  it('finds snaps that it missed before, also ones that it has not met', () => {
    const lesson = learn(five(dull), [], LESSON_AT);
    expect(lesson.before.snaps).toBe(0);
    expect(lesson.after.snaps).toBeGreaterThanOrEqual(4);
    expect(count(five(dull), lesson.weights!)).toBeGreaterThanOrEqual(4);
    // And it still knows the ordinary ones.
    expect(count(five(clear), lesson.weights!)).toBe(5);
    expect(usable(lesson.weights)).toBe(true);
  });
  it('changes nothing where Cloak hears the snaps already', () => {
    const lesson = learn(five(clear), [], LESSON_AT);
    expect(lesson).toMatchObject({ of: 5, before: { snaps: 5 }, weights: null });
  });
  it('changes nothing if the snaps cannot be told from the other noises', () => {
    expect(learn(five(dull), [...five(dull), ...five(dull)], LESSON_AT).weights).toBeNull();
  });
  it('does not use weights from before an update', () => {
    expect(usable({ ...GENERAL, base: 1 })).toBe(false);
    expect(usable(null)).toBe(false);
  });
});

describe('the lesson', () => {
  const states: (LessonState | null)[] = [];
  const keep = vi.fn();
  const result = (weights: SnapLesson['weights']): SnapLesson => ({
    of: 5,
    before: { snaps: 1, noises: 0 },
    after: { snaps: 5, noises: 0 },
    weights,
  });
  const lessonOf = vi.fn(() => Promise.resolve(result(GENERAL)));
  let t: SnapTeacher;
  const snap = async (n: number, everyMs = 1000): Promise<void> => {
    for (let i = 0; i < n; i++) {
      t.hear(Promise.resolve(clear()));
      await vi.advanceTimersByTimeAsync(everyMs);
    }
  };
  beforeEach(() => {
    vi.useFakeTimers();
    states.length = 0;
    keep.mockClear();
    lessonOf.mockClear();
    t = new SnapTeacher({ onChange: (s) => states.push(s), learn: lessonOf, keep }, () => Date.now());
  });
  afterEach(() => void vi.useRealTimers());

  it('takes five snaps, then 20 seconds of noises, and keeps what helped', async () => {
    t.start();
    await snap(SNAPS);
    expect(t.state?.step).toBe('noises');
    await snap(3, 500);
    await vi.advanceTimersByTimeAsync((NOISE_S + 1) * 1000);
    const [snaps, noises] = lessonOf.mock.calls[0] as unknown as [SnapSound[], SnapSound[]];
    expect([snaps.length, noises.length]).toEqual([5, 3]);
    expect(keep).toHaveBeenCalledWith(GENERAL);
    expect(t.state).toMatchObject({ step: 'done', kept: true, before: { snaps: 1 }, after: { snaps: 5 } });
    expect(t.busy).toBe(false);
  });
  it('asks for slower snaps, which it can tell apart', async () => {
    t.start();
    await snap(3, 300);
    expect(t.state).toMatchObject({ step: 'snaps', heard: 1 });
    expect((t.state as { hint: string }).hint).toContain('slower');
  });
  it('does not take a late answer to a snap for a noise', async () => {
    t.start();
    await snap(SNAPS - 1);
    let late: (s: SnapSound) => void = () => undefined;
    t.hear(new Promise((resolve) => (late = resolve)));
    await vi.advanceTimersByTimeAsync(1000);
    await snap(1);
    expect(t.state?.step).toBe('noises');
    late(clear());
    await vi.advanceTimersByTimeAsync((NOISE_S + 1) * 1000);
    expect((lessonOf.mock.calls[0] as unknown as [unknown, unknown[]])[1]).toHaveLength(0);
  });
  it('gives up without snaps, and forgets the answer after Stop', async () => {
    t.start();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(t.state?.step).toBe('failed');
    t.start();
    await snap(SNAPS);
    t.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.state).toBeNull();
    expect(lessonOf).not.toHaveBeenCalled();
  });
  it('says so when the sound model fails', async () => {
    t.start();
    t.hear(Promise.reject(new Error('x')));
    await vi.advanceTimersByTimeAsync(10);
    expect(t.state?.step).toBe('failed');
    t.hear(Promise.reject(new Error('nobody waits for this')));
    await vi.advanceTimersByTimeAsync(10);
  });
});
