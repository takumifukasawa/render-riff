// G1a (f4-node-graph.md row G1a; decision 0043 "G-S2 result"): a VFX lane rebuilt through the
// production path (rebuildLaneVfxLayer: async pipelines, swap by revision at the frame boundary)
// while a rAF loop keeps simulating + drawing the layer (graph.vfxLaneSwapProbe,
// host/vfx-lane-swap-probe.ts). Limits: main thread max <= 2 ms around the swap at 1M particles,
// rAF interval max <= steady p95 + 1 frame, edit -> swap <= 200 ms (1M) / 60 ms (4096) after one
// warm-up rebuild (the process's first async build, reported as coldMs); a broken
// change fails with line-numbered errors while the old lane keeps running; a lit lane (Voxels on a
// deferred layer, G-buffer + shadow) swaps without any synchronous pipeline creation.
import { expect, test } from './fixtures';
import type {} from '../src/renderer/src/stage3/test-hook';

test('a VFX lane is rebuilt asynchronously and swapped without stopping the output', async ({
  hook,
}) => {
  test.setTimeout(180_000);
  for (const [lit, particles] of [
    [false, 4096],
    [false, 1 << 20],
    [true, 1 << 20],
  ] as const) {
    const r = await hook.page.evaluate(
      (spec) => window.__renderRiffTest!.graph.vfxLaneSwapProbe(spec),
      { particles, steadyFrames: 120, afterFrames: 120, lit },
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
    if (particles > 4096) expect(r.swapWindow.cpuMs.max).toBeLessThanOrEqual(2);
    // edit -> swap: the row's limits are for the quad lane (G-S2's case); the lit 1M lane is
    // GPU-bound here (1M instanced cubes into G-buffer + shadow), its time is logged only.
    if (!lit) expect(r.editToSwapMs).toBeLessThanOrEqual(particles > 4096 ? 200 : 60);
  }
});
