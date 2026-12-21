// G1a (f4-node-graph.md row G1a; decision 0043 "G-S2 result"): a VFX lane rebuilt through the
// production path (rebuildLaneVfxLayer: async pipelines, swap by revision at the frame boundary)
// while a rAF loop keeps simulating + drawing the layer (graph.vfxLaneSwapProbe,
// host/vfx-lane-swap-probe.ts). Limits: main thread max <= 2 ms around the swap at 1M particles,
// rAF interval max <= steady p95 + 1 frame, edit -> swap <= 200 ms (1M) / 60 ms (4096) after one
// warm-up rebuild (the process's first async build, reported as coldMs); a broken
// change fails with line-numbered errors while the old lane keeps running; a lit lane (Voxels on a
// deferred layer, G-buffer + shadow) swaps without any synchronous pipeline creation, edit -> swap
// <= 300 ms at 1M (median of 3 runs; F4 decision log 2026-12-22).
// G1b: a Trails lane (heads + strips) whose update stack changes keeps its strip ring, event
// buffers and pool: the strip count and the live head count are the same before and after the
// swap, with the same main-thread limit.
import { expect, test } from './fixtures';
import type {} from '../src/renderer/src/stage3/test-hook';

const LIT_RUNS = 3;
const LIT_EDIT_TO_SWAP_MS = 300;

test('a VFX lane is rebuilt asynchronously and swapped without stopping the output', async ({
  hook,
}) => {
  test.setTimeout(240_000);
  const litEditToSwap: number[] = [];
  for (const [kind, particles] of [
    ['quad', 4096],
    ['quad', 1 << 20],
    ['trails', 512],
    ...Array.from({ length: LIT_RUNS }, () => ['lit', 1 << 20] as const),
  ] as const) {
    const lit = kind === 'lit';
    const trails = kind === 'trails';
    const r = await hook.page.evaluate(
      (spec) => window.__renderRiffTest!.graph.vfxLaneSwapProbe(spec),
      { particles, steadyFrames: 120, afterFrames: 120, lit, trails },
    );
    console.log(`[g1a] ${JSON.stringify(r)}`);
    expect(r.rev1).toMatchObject({ revision: 2, status: 'staged', kept: true });
    expect(r.carried).toEqual({ param: 2.5, slot: 2.5 }); // the live edit survived the rebuild
    // the broken rev 3: failed with `post: <line>:<col> ...`, rev 2 keeps running its particles
    expect(r.rev2).toMatchObject({ revision: 3, status: 'failed' });
    expect(r.laneError?.join(' ')).toMatch(/post: \d+:\d+ /);
    expect(r.revisionAfter).toBe(2);
    expect(r.aliveAfter).toBe(particles);
    expect(r.syncPipelines).toBe(0);
    const frame = r.steady.rafMs.median;
    expect(r.swapWindow.rafMs.max).toBeLessThanOrEqual(r.steady.rafMs.p95 + frame);
    if (particles > 4096 || trails) expect(r.swapWindow.cpuMs.max).toBeLessThanOrEqual(2);
    if (trails) {
      // G1b: the strips and the heads went over to the new lane (no reset)
      expect(r.trailsBefore).toEqual({ strips: particles, alive: particles });
      expect(r.trailsAfter).toEqual(r.trailsBefore);
    }
    // edit -> swap: the quad lane per run (G-S2's case); the lit 1M lane is GPU-bound here (1M
    // instanced cubes into G-buffer + shadow): its own limit on the median of the runs below.
    if (kind === 'quad') expect(r.editToSwapMs).toBeLessThanOrEqual(particles > 4096 ? 200 : 60);
    if (lit) litEditToSwap.push(r.editToSwapMs);
  }
  const sorted = [...litEditToSwap].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)]!;
  console.log(`[g1b] lit 1M edit->swap ms ${JSON.stringify(litEditToSwap)} median ${median}`);
  expect(median).toBeLessThanOrEqual(LIT_EDIT_TO_SWAP_MS);
});
