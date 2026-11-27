import { describe, expect, it } from 'vitest';
import {
  createRevisionGate,
  issueRevisionGate,
  currentRevisionGate,
  acceptRevisionGate,
} from './revision-gate';

describe('RevisionGate', () => {
  it('issues increasing revisions per target', () => {
    const g = createRevisionGate();
    expect([
      issueRevisionGate(g, 'a'),
      issueRevisionGate(g, 'a'),
      issueRevisionGate(g, 'b'),
      issueRevisionGate(g, 'a'),
    ]).toEqual([1, 2, 1, 3]);
    expect(currentRevisionGate(g, 'a')).toBe(3);
    expect(currentRevisionGate(g, 'zzz')).toBe(0);
  });

  it('accepts only the latest revision', () => {
    const g = createRevisionGate();
    const r1 = issueRevisionGate(g, 'a');
    expect(acceptRevisionGate(g, 'a', r1)).toBe(true);
    const r2 = issueRevisionGate(g, 'a');
    expect(acceptRevisionGate(g, 'a', r1)).toBe(false);
    expect(acceptRevisionGate(g, 'a', r2)).toBe(true);
  });

  it('drops the older response when responses arrive out of order', () => {
    const g = createRevisionGate();
    const r1 = issueRevisionGate(g, 'a');
    const r2 = issueRevisionGate(g, 'a');
    const accepted: number[] = [];
    for (const r of [r2, r1]) if (acceptRevisionGate(g, 'a', r)) accepted.push(r);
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
      const g = createRevisionGate();
      issueRevisionGate(g, 'a');
      issueRevisionGate(g, 'a');
      issueRevisionGate(g, 'a');
      expect(order.filter((r) => acceptRevisionGate(g, 'a', r))).toEqual([3]);
    }
  });

  it('targets are independent', () => {
    const g = createRevisionGate();
    const a1 = issueRevisionGate(g, 'a');
    issueRevisionGate(g, 'b');
    issueRevisionGate(g, 'b');
    expect(acceptRevisionGate(g, 'a', a1)).toBe(true);
    expect(acceptRevisionGate(g, 'b', 1)).toBe(false);
  });

  it('rejects never-issued revisions', () => {
    const g = createRevisionGate();
    expect(acceptRevisionGate(g, 'a', 1)).toBe(false);
    issueRevisionGate(g, 'a');
    expect(acceptRevisionGate(g, 'a', 2)).toBe(false);
  });
});
