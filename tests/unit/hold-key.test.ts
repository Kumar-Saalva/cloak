import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HOLD_BLIND_MS, HOLD_MAX_MS, HoldKey } from '../../src/triggers/hold-key';

let keyboard = true;
const onHold = vi.fn();
const key = (): HoldKey => new HoldKey({ onHold, hasKeyboard: () => keyboard }, () => Date.now());
const none = { altKey: false, ctrlKey: false, metaKey: false };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(100_000);
  onHold.mockClear();
  keyboard = true;
});
afterEach(() => void vi.useRealTimers());

it('listens as long as the key is held, up to 30 seconds, also when Chrome repeats the key', () => {
  const k = key();
  k.press();
  for (let t = 0; t < HOLD_MAX_MS - 1000; t += 1000) {
    vi.advanceTimersByTime(1000);
    k.press();
  }
  expect(onHold.mock.calls).toEqual([[true]]);
  vi.advanceTimersByTime(1000);
  expect(onHold.mock.calls).toEqual([[true], [false]]);
});
it('ends with the key, and only once', () => {
  const k = key();
  k.press();
  k.keyUp();
  k.keyUp();
  vi.advanceTimersByTime(HOLD_MAX_MS);
  expect(onHold.mock.calls).toEqual([[true], [false]]);
});
it('ends when the mouse shows that no modifier is down any more', () => {
  const k = key();
  k.press();
  k.modifiers({ ...none, altKey: true });
  expect(k.held).toBe(true);
  k.modifiers(none);
  expect(k.held).toBe(false);
});
it('ends when the window loses the focus, but not for a flicker', () => {
  const k = key();
  k.press();
  keyboard = false;
  k.away();
  keyboard = true;
  vi.advanceTimersByTime(1000);
  expect(k.held).toBe(true);
  keyboard = false;
  k.away();
  vi.advanceTimersByTime(1000);
  expect(k.held).toBe(false);
});
it('is short where the release cannot be seen, and after a quick tap', () => {
  const k = key();
  keyboard = false;
  k.press();
  vi.advanceTimersByTime(HOLD_BLIND_MS);
  expect(k.held).toBe(false);
  keyboard = true;
  k.keyUp();
  vi.advanceTimersByTime(50);
  k.press();
  vi.advanceTimersByTime(HOLD_BLIND_MS - 1);
  expect(k.held).toBe(true);
  vi.advanceTimersByTime(1);
  expect(k.held).toBe(false);
});
