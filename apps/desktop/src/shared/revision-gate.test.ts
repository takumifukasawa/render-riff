import { describe, expect, it } from 'vitest';
import { RevisionGate } from './revision-gate';

describe('RevisionGate', () => {
  it('issues increasing revisions per target', () => {
    const g = new RevisionGate();
    expect([g.issue('a'), g.issue('a'), g.issue('b'), g.issue('a')]).toEqual([1, 2, 1, 3]);
    expect(g.current('a')).toBe(3);
    expect(g.current('zzz')).toBe(0);
  });

  it('accepts only the latest revision', () => {
    const g = new RevisionGate();
    const r1 = g.issue('a');
    expect(g.accept('a', r1)).toBe(true);
    const r2 = g.issue('a');
    expect(g.accept('a', r1)).toBe(false);
    expect(g.accept('a', r2)).toBe(true);
  });

  it('drops the older response when responses arrive out of order', () => {
    const g = new RevisionGate();
    const r1 = g.issue('a');
    const r2 = g.issue('a');
    const accepted: number[] = [];
    for (const r of [r2, r1]) if (g.accept('a', r)) accepted.push(r);
    expect(accepted).toEqual([r2]);
  });

  it('every interleaving of 3 responses accepts exactly the latest', () => {
    const perms = (xs: number[]): number[][] =>
      xs.length <= 1
        ? [xs]
        : xs.flatMap((x, i) =>
            perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]),
          );
    for (const order of perms([1, 2, 3])) {
      const g = new RevisionGate();
      g.issue('a');
      g.issue('a');
      g.issue('a');
      expect(order.filter((r) => g.accept('a', r))).toEqual([3]);
    }
  });

  it('targets are independent', () => {
    const g = new RevisionGate();
    const a1 = g.issue('a');
    g.issue('b');
    g.issue('b');
    expect(g.accept('a', a1)).toBe(true);
    expect(g.accept('b', 1)).toBe(false);
  });

  it('rejects never-issued revisions', () => {
    const g = new RevisionGate();
    expect(g.accept('a', 1)).toBe(false);
    g.issue('a');
    expect(g.accept('a', 2)).toBe(false);
  });
});
