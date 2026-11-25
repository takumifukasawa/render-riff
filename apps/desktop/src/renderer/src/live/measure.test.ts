import { describe, expect, it } from 'vitest';
import type { ApplySample } from './apply-metrics';
import { accelBodies, buildMeasureResult } from './measure';

const sample = (phase: 'first' | 'continuous', pipelineMs: number): ApplySample => ({
  revision: 1,
  outcome: 'applied',
  phase,
  substitution: null,
  pressedAt: 0,
  compileSentAt: 0,
  compileReturnedAt: 10,
  convertMs: 1,
  utilityRoundTripMs: 2,
  ipcRoundTripMs: 4,
  engineSentAt: 10,
  engineReturnedAt: 30,
  moduleMs: 1,
  compilationInfoMs: 1,
  pipelineMs,
  firstFrameAt: 30,
  totalMs: 30,
});

describe('buildMeasureResult', () => {
  it('summarizes first and continuous separately and keeps raw stages', () => {
    const r = buildMeasureResult(
      [sample('first', 40), sample('continuous', 4), sample('continuous', 6)],
      { electron: '45', chrome: '1', particleCount: 1000, requested: 2 },
    );
    expect(r.first.pipeline.median).toBe(40);
    expect(r.continuous.pipeline).toEqual({ count: 2, median: 5, p95: 6 });
    expect(r.raw).toHaveLength(3);
    expect(r.raw[0]!.phase).toBe('first');
    expect(r.failed).toBe(0);
  });
  it('counts non-applied samples as failed', () => {
    const bad = { ...sample('continuous', 1), outcome: 'gpu-failed' as const, firstFrameAt: null };
    expect(buildMeasureResult([bad], { requested: 1 }).failed).toBe(1);
  });
});

describe('accelBodies', () => {
  it('generates pairwise distinct valid-looking acceleration functions', () => {
    const bodies = accelBodies(50);
    expect(bodies).toHaveLength(51);
    expect(new Set(bodies).size).toBe(51);
    for (const b of bodies) expect(b).toContain('vec3 acceleration(');
  });
});
