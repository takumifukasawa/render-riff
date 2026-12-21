// G-S2 spike (decision 0043 "G-S2 result"): a whole VFX lane rebuilt off the frame path
// (create*PipelineAsync) and swapped in at a frame boundary by revision while frames keep running
// (graph.vfxLaneSwapProbe, host/vfx-lane-swap-probe.ts): the particle pool is adopted, the live
// param value carried, a broken rebuild leaves the running lane in place. Logs the frame times
// around the swap vs. steady state, and the same edit built synchronously for comparison.
import { expect, test } from './fixtures';
import type {} from '../src/renderer/src/stage3/test-hook';

test('a VFX lane is rebuilt asynchronously and swapped without stopping the output', async ({
  hook,
}) => {
  test.setTimeout(180_000);
  const { loadShaderCompiler } = await import('@render-riff/shader-compiler-wasm');
  // The spike file is not exported by the package; Node needs the extension.
  const spikePath = '@render-riff/vfx/src/spike/gs1-custom-module.ts';
  const { GS1_CURL_GLSL } = (await import(spikePath)) as { GS1_CURL_GLSL: string };
  const sc = loadShaderCompiler();
  sc.compileVfxModuleSpike!('warm', GS1_CURL_GLSL); // wasm warm-up (decision 0043 G-S1: 12 ms)
  const t = performance.now();
  const c = sc.compileVfxModuleSpike!('curl', GS1_CURL_GLSL);
  const compileMs = performance.now() - t;
  expect(c.diagnostics).toEqual([]);
  const module = { wgsl: c.wgsl!, entry: c.entry, params: c.params };
  for (const [mode, particles] of [
    ['async', 4096],
    ['async', 1 << 20],
    ['sync', 1 << 20],
  ] as const) {
    const r = await hook.page.evaluate(
      (spec) => window.__renderRiffTest!.graph.vfxLaneSwapProbe(spec),
      { module, particles, steadyFrames: 120, afterFrames: 120, mode },
    );
    console.log(`[gs2] wasm module compile ${compileMs.toFixed(2)} ms ${JSON.stringify(r)}`);
    expect(r.rev1?.status).toBe('staged');
    expect(r.currentIsRev1).toBe(true);
    expect(r.carried).toContain('drag1.coefficient');
    expect(r.rev2).toMatchObject({ status: 'failed' });
    expect(r.laneError).toContain('post');
    if (mode === 'async') {
      expect(r.keptParticles).toBe(true);
      expect(r.aliveAfter).toBe(particles); // the pool survived the swap and the failed rebuild
      expect(r.moduleEffect).toBeGreaterThan(1e-3); // the new kernel runs
      expect(r.maxError).toBeLessThan(1e-4); // ... with the carried drag1 value
    }
  }
});
