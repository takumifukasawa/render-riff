/**
 * PF03 (review concurrency C8): the Project panel's listing is read again on many triggers (mount,
 * Refresh, the scene / function set, every sketch watcher event, after each file operation) and
 * each read is an async directory walk in main, so two reads can resolve out of order. A gate
 * numbers the requests; only the newest one's result (or error) is applied, so a stale listing
 * never overwrites a newer one. Plain data + functions; vitest `latest-only.test.ts`.
 */
export type LatestGate = { seq: number };

export const createLatestGate = (): LatestGate => ({ seq: 0 });

/**
 * Awaits `request` and hands its result to `apply` (or its error to `fail`) only if no newer
 * request went through the same gate meanwhile. Resolves true when it was applied.
 */
export async function latestOnly<T>(
  gate: LatestGate,
  request: Promise<T>,
  apply: (value: T) => void,
  fail: (error: unknown) => void,
): Promise<boolean> {
  const n = ++gate.seq;
  try {
    const value = await request;
    if (n !== gate.seq) return false;
    apply(value);
    return true;
  } catch (e) {
    if (n !== gate.seq) return false;
    fail(e);
    return true;
  }
}
