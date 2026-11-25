import { describe, expect, it } from 'vitest';
import { ApplyMetrics, formatSample, type ApplySample } from './apply-metrics';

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
    const m = new ApplyMetrics(2, (l) => lines.push(l));
    [1, 2, 3].forEach((r) => m.record(sample(r)));
    expect(m.samples().map((s) => s.revision)).toEqual([2, 3]);
    expect(lines).toHaveLength(3);
    expect(lines[2]).toContain('firstFrame=9.00');
  });
  it('labels substitution tests', () => {
    expect(formatSample({ ...sample(1), substitution: 'no-entry-point' })).toContain(
      'SUBSTITUTION TEST: no-entry-point',
    );
  });

  it('notifies subscribers after each record until unsubscribed', () => {
    const m = new ApplyMetrics();
    let n = 0;
    const off = m.subscribe(() => n++);
    m.record(sample(1));
    off();
    m.record(sample(2));
    expect(n).toBe(1);
  });
});

describe('ApplyMetrics measure runs', () => {
  it('never evicts the active run first sample and filters samples by run id', () => {
    const m = new ApplyMetrics(3);
    m.record({ ...sample(0), phase: 'first' });
    m.beginRun('run-A');
    m.record({ ...sample(1), phase: 'first' });
    [2, 3, 4, 5].forEach((r) => m.record(sample(r)));
    const kept = m.samples().map((s) => s.revision);
    expect(kept).toContain(1);
    expect(kept).toHaveLength(3);
    expect(m.samples('run-A').every((s) => s.runId === 'run-A')).toBe(true);
    expect(m.samples('run-A')[0]!.phase).toBe('first');
  });

  it('keeps samples of an earlier run out of a later run', () => {
    const m = new ApplyMetrics(10);
    m.beginRun('A');
    m.record({ ...sample(1), phase: 'first' });
    m.beginRun('B');
    m.record({ ...sample(2), phase: 'first' });
    expect(m.samples('B').map((s) => s.revision)).toEqual([2]);
  });
});
