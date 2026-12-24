import { describe, expect, it } from 'vitest';
import type { HostStats } from '../host/render-host';
import { failureStatus } from './FailureControl';

const base = (o: Partial<HostStats> = {}): HostStats =>
  ({
    recovery: { state: 'ok', count: 0, lastMs: null, lastReason: null },
    panic: 'off',
    postFallback: false,
    failedPasses: [],
    skippedPasses: [],
    ...o,
  }) as HostStats;

describe('failureStatus', () => {
  it('is silent while nothing is wrong', () => {
    expect(failureStatus(undefined)).toBeNull();
    expect(failureStatus(base())).toBeNull();
  });
  it('shows the recovery progress, the result and a failed recovery', () => {
    expect(
      failureStatus(
        base({
          recovery: { state: 'recovering', count: 0, lastMs: null, lastReason: 'destroyed' },
        }),
      ),
    ).toBe('GPU lost (destroyed): recovering...');
    expect(
      failureStatus(
        base({ recovery: { state: 'ok', count: 2, lastMs: 1234, lastReason: 'unknown' } }),
      ),
    ).toBe('GPU recovered in 1.2 s (x2)');
    expect(
      failureStatus(
        base({ recovery: { state: 'failed', count: 0, lastMs: null, lastReason: 'x' } }),
      ),
    ).toMatch(/restart the app/);
  });
  it('names the disabled passes', () => {
    expect(failureStatus(base({ failedPasses: ['bloom'] }))).toBe(
      'pass disabled: bloom (fallback blit)',
    );
  });
  it('G5P7: a user post pass is only skipped, no fallback stands in', () => {
    const post = { failedPasses: ['post:scan'], skippedPasses: ['post:scan'] };
    expect(failureStatus(base(post))).toBe('post pass failed: post:scan (skipped, the others run)');
    expect(failureStatus(base({ ...post, failedPasses: ['bloom', 'post:scan'] }))).toBe(
      'pass disabled: bloom (fallback blit); post pass failed: post:scan (skipped, the others run)',
    );
  });
  it('R401: says when the last-good restore was skipped by the crash-loop breaker', () => {
    const lg = { state: 'skipped' as const, skipped: ['post.grade', 'vfx.sparks.update'] };
    expect(failureStatus(base(), lg)).toMatch(/last-good not restored.*2 source/);
    expect(failureStatus(base(), { state: 'restored', skipped: [] })).toBeNull();
  });
});
