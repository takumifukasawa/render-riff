// Decision 0026 (CS05): helpers for frame-budget asserts that count only the over-2-vsync host tick
// intervals inside the measured action's time (scripts/vsync.mjs `attributeOverVsyncs`).
import type { Page } from '@playwright/test';
import { clockOffset, type AttributedInterval } from '../../../scripts/vsync.mjs';

/** A page's wall clock (ms since the epoch), the clock `timing.ticks` uses. */
export const wallNow = (p: Page): Promise<number> =>
  p.evaluate(() => performance.timeOrigin + performance.now());

/**
 * Offset of `other`'s wall clock from `base`'s (other = base + offset) and its error bound, from
 * `n` round trips through the test process. Two renderer processes each derive their
 * `performance.timeOrigin` on their own, so times from another page are shifted by this before
 * they are compared with `base`'s ticks. Do not call while either page's main thread is blocked.
 */
export async function alignClocks(
  base: Page,
  other: Page,
  n = 8,
): Promise<{ offset: number; err: number }> {
  const samples: Array<{ before: number; other: number; after: number }> = [];
  for (let i = 0; i < n; i++) {
    const before = await wallNow(base);
    const o = await wallNow(other);
    const after = await wallNow(base);
    samples.push({ before, other: o, after });
  }
  return clockOffset(samples);
}

/** Over-2-vsync intervals outside the action, for the log (ms, offset in the window, distance). */
export const describeOutside = (xs: AttributedInterval[], t0: number) =>
  xs.map((x) => ({
    ms: +x.ms.toFixed(1),
    at: +(x.start - t0).toFixed(0),
    fromAction: x.fromAction === null ? null : +x.fromAction.toFixed(0),
    action: x.action,
  }));
