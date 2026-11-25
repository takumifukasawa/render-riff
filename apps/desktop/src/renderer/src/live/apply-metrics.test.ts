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
