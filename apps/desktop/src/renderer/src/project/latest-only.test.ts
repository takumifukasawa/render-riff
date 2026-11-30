import { describe, expect, it } from 'vitest';
import { createLatestGate, latestOnly } from './latest-only';

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => ((resolve = a), (reject = b)));
  return { promise, resolve, reject };
}

describe('latestOnly (PF03 C8: refresh results are ordered)', () => {
  it('an older listing resolving after a newer one is dropped', async () => {
    const gate = createLatestGate();
    const shown: string[] = [];
    const old = deferred<string>();
    const recent = deferred<string>();
    const a = latestOnly(
      gate,
      old.promise,
      (v) => shown.push(v),
      () => {},
    );
    const b = latestOnly(
      gate,
      recent.promise,
      (v) => shown.push(v),
      () => {},
    );
    recent.resolve('new');
    old.resolve('stale');
    expect(await b).toBe(true);
    expect(await a).toBe(false);
    expect(shown).toEqual(['new']);
  });
  it('a stale error does not replace a newer listing; the newest error is shown', async () => {
    const gate = createLatestGate();
    const errors: unknown[] = [];
    const old = deferred<string>();
    const a = latestOnly(
      gate,
      old.promise,
      () => {},
      (e) => errors.push(e),
    );
    const b = latestOnly(
      gate,
      Promise.reject(new Error('now')),
      () => {},
      (e) => errors.push(e),
    );
    old.reject(new Error('stale'));
    await Promise.all([a, b]);
    expect(errors.map((e) => (e as Error).message)).toEqual(['now']);
  });
  it('in order, every result applies', async () => {
    const gate = createLatestGate();
    const shown: number[] = [];
    await latestOnly(
      gate,
      Promise.resolve(1),
      (v) => shown.push(v),
      () => {},
    );
    await latestOnly(
      gate,
      Promise.resolve(2),
      (v) => shown.push(v),
      () => {},
    );
    expect(shown).toEqual([1, 2]);
  });
});
