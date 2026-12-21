// G-S1 spike (decision 0043 "G-S1 result"), option (c) on real WebGPU: a custom GLSL module
// compiled alone (shader-compiler wasm, `compileVfxModuleSpike`) and spliced between two built-in
// Drag blocks of a lane `post` kernel gives drag2(module(drag1(v))) for every particle
// (graph.vfxModuleProbe, host/vfx-module-probe.ts). Logs the pipeline-creation and GPU times the
// decision quotes, including option (a)'s extra dispatch.
import { expect, test } from './fixtures';
import type {} from '../src/renderer/src/stage3/test-hook';

test('a custom GLSL module runs between two built-in VFX blocks on the GPU', async ({ hook }) => {
  test.setTimeout(120_000);
  const { loadShaderCompiler } = await import('@render-riff/shader-compiler-wasm');
  // The spike file is not exported by the package; Node needs the extension.
  const spikePath = '@render-riff/vfx/src/spike/gs1-custom-module.ts';
  const { GS1_CURL_GLSL } = (await import(spikePath)) as { GS1_CURL_GLSL: string };
  const sc = loadShaderCompiler();
  const t = performance.now();
  const c = sc.compileVfxModuleSpike!('curl', GS1_CURL_GLSL);
  const compileMs = performance.now() - t;
  expect(c.diagnostics).toEqual([]);
  const module = { wgsl: c.wgsl!, entry: c.entry, params: c.params };
  for (const [particles, frames] of [
    [4096, 5],
    [1 << 20, 60],
  ] as const) {
    const r = await hook.page.evaluate(
      (spec) => window.__renderRiffTest!.graph.vfxModuleProbe(spec),
      { module, particles, frames },
    );
    console.log(
      `[gs1] wasm module compile ${compileMs.toFixed(2)} ms (first call) ${JSON.stringify(r)}`,
    );
    expect(r.moduleEffect).toBeGreaterThan(1e-3); // the module changed the velocity
    expect(r.maxError).toBeLessThan(1e-4);
  }
});
