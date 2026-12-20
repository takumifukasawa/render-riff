import { describe, expect, it } from 'vitest';
import {
  formatSample,
  type ApplySample,
  createApplyMetrics,
  recordApplyMetrics,
  samplesApplyMetrics,
  subscribeApplyMetrics,
  beginRunApplyMetrics,
} from './apply-metrics';

const sample = (revision: number): ApplySample => ({
  revision,
  outcome: 'applied',
  phase: 'continuous',
  substitution: null,
  pressedAt: 0,
  compileSentAt: 0,
  compileReturnedAt: 2,
  convertMs: 1,
  utilityRoundTripMs: 1.5,
  ipcRoundTripMs: 2,
  engineSentAt: 2,
  engineReturnedAt: 5,
  moduleMs: 0.1,
  compilationInfoMs: 1,
  pipelineMs: 2,
  firstFrameAt: 9,
  totalMs: 9,
});

describe('ApplyMetrics', () => {
  it('keeps the newest `capacity` samples and echoes each one', () => {
    const lines: string[] = [];
    const m = createApplyMetrics(2, (l) => lines.push(l));
    [1, 2, 3].forEach((r) => recordApplyMetrics(m, sample(r)));
    expect(samplesApplyMetrics(m).map((s) => s.revision)).toEqual([2, 3]);
    expect(lines).toHaveLength(3);
    expect(lines[2]).toContain('firstFrame=9.00');
  });
  it('labels substitution tests', () => {
    expect(formatSample({ ...sample(1), substitution: 'no-entry-point' })).toContain(
      'SUBSTITUTION TEST: no-entry-point',
    );
  });

  it('notifies subscribers after each record until unsubscribed', () => {
    const m = createApplyMetrics();
    let n = 0;
    const off = subscribeApplyMetrics(m, () => n++);
    recordApplyMetrics(m, sample(1));
    off();
    recordApplyMetrics(m, sample(2));
    expect(n).toBe(1);
  });
});

describe('ApplyMetrics measure runs', () => {
  it('never evicts the active run first sample and filters samples by run id', () => {
    const m = createApplyMetrics(3);
    recordApplyMetrics(m, { ...sample(0), phase: 'first' });
    beginRunApplyMetrics(m, 'run-A');
    recordApplyMetrics(m, { ...sample(1), phase: 'first' });
    [2, 3, 4, 5].forEach((r) => recordApplyMetrics(m, sample(r)));
    const kept = samplesApplyMetrics(m).map((s) => s.revision);
    expect(kept).toContain(1);
    expect(kept).toHaveLength(3);
    expect(samplesApplyMetrics(m, 'run-A').every((s) => s.runId === 'run-A')).toBe(true);
    expect(samplesApplyMetrics(m, 'run-A')[0]!.phase).toBe('first');
  });

  it('keeps samples of an earlier run out of a later run', () => {
    const m = createApplyMetrics(10);
    beginRunApplyMetrics(m, 'A');
    recordApplyMetrics(m, { ...sample(1), phase: 'first' });
    beginRunApplyMetrics(m, 'B');
    recordApplyMetrics(m, { ...sample(2), phase: 'first' });
    expect(samplesApplyMetrics(m, 'B').map((s) => s.revision)).toEqual([2]);
  });
});
