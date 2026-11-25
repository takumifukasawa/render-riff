import { describe, expect, it } from 'vitest';
import type { ApplySample } from './apply-metrics';
import { STAGES, formatMs, stagesOf, summarizeByPhase, readoutRows } from './apply-stages';

const sample = (over: Partial<ApplySample> = {}): ApplySample => ({
  revision: 1,
  outcome: 'applied',
  phase: 'continuous',
  substitution: null,
  pressedAt: 100,
  compileSentAt: 100,
  compileReturnedAt: 110,
  convertMs: 2,
  utilityRoundTripMs: 4,
  ipcRoundTripMs: 9,
  engineSentAt: 110,
  engineReturnedAt: 130,
  moduleMs: 0.5,
  compilationInfoMs: 1.5,
  pipelineMs: 6,
  firstFrameAt: 130,
  totalMs: 30,
  ...over,
});

describe('stagesOf', () => {
  it('splits an applied sample into conversion / IPC / module / pipeline / frame', () => {
    const s = stagesOf(sample())!;
    expect(s.convert).toBe(2);
    expect(s.ipc).toBe(7); // round trip 9 minus conversion 2
    expect(s.module).toBe(2); // module 0.5 + getCompilationInfo 1.5
    expect(s.pipeline).toBe(6);
    expect(s.frame).toBe(12); // (130 - 110) - module 2 - pipeline 6: wait for the first frame
    expect(s.total).toBe(30);
  });

  it('returns null for samples that did not reach a first frame', () => {
    expect(stagesOf(sample({ outcome: 'compile-failed', firstFrameAt: null }))).toBeNull();
    expect(stagesOf(sample({ firstFrameAt: null }))).toBeNull();
  });

  it('clamps rounding negatives to 0', () => {
    const s = stagesOf(sample({ ipcRoundTripMs: 1.9, convertMs: 2 }))!;
    expect(s.ipc).toBe(0);
  });
});

describe('summarizeByPhase', () => {
  it('groups applied samples by phase and summarizes each stage', () => {
    const rows = [
      sample({ phase: 'first', pipelineMs: 50 }),
      sample({ phase: 'continuous', pipelineMs: 4 }),
      sample({ phase: 'continuous', pipelineMs: 6 }),
      sample({ phase: 'continuous', outcome: 'gpu-failed', firstFrameAt: null }),
    ];
    const by = summarizeByPhase(rows);
    expect(by.first.pipeline.count).toBe(1);
    expect(by.first.pipeline.median).toBe(50);
    expect(by.continuous.pipeline).toEqual({ count: 2, median: 5, p95: 6 });
    expect(Object.keys(by.continuous)).toEqual([...STAGES]);
  });
});

describe('readout formatting', () => {
  it('formats ms compactly', () => {
    expect(formatMs(null)).toBe('-');
    expect(formatMs(0.456)).toBe('0.46');
    expect(formatMs(12.34)).toBe('12.3');
    expect(formatMs(123.4)).toBe('123');
  });

  it('builds one row per stage with last / median / p95', () => {
    const rows = readoutRows([sample({ pipelineMs: 4 }), sample({ pipelineMs: 6 })]);
    const pipeline = rows.find((r) => r.stage === 'pipeline')!;
    expect(pipeline).toMatchObject({ last: '6.00', median: '5.00', p95: '6.00', count: 2 });
    expect(rows.map((r) => r.stage)).toEqual([...STAGES]);
  });

  it('shows dashes when there are no continuous samples yet', () => {
    const rows = readoutRows([sample({ phase: 'first' })]);
    expect(rows.every((r) => r.median === '-' && r.p95 === '-' && r.count === 0)).toBe(true);
    expect(rows[0]!.last).not.toBe('-'); // last sample is still shown
  });
});
