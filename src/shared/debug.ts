/** Counters for the e2e build only; `__E2E__` is replaced at build time, so releases expose nothing. */
declare const __E2E__: boolean;

export const debug = { framesOpened: 0, framesClosed: 0, processed: 0, passed: 0, held: 0, live: 0 };

export function exposeDebug(extra: Record<string, unknown>): void {
  if (__E2E__) Object.assign(window, { __cloak: { debug, ...extra } });
}
