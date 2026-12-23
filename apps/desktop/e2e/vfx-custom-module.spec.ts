// G2a (f4-node-graph.md row G2a; decision 0043 "Custom module file"): a custom GLSL module file in
// a lane's update stack, on real WebGPU. Replaces the G-S1 spike spec (gs1-custom-module).
//
// 1. Numbers (graph.vfxModuleProbe, host/vfx-module-probe.ts): the production codegen's `post`
//    kernel for Drag -> module -> Drag -> AgeAndKill gives the same velocity as a CPU copy of the
//    stack (f32, within 1e-6) at 4096 and 1M particles; at 1M the kernel's GPU time is within
//    +0.1 ms of the same effect without the module (timestamps tick at ~65 us, medians), and its
//    pipeline creation within +3 ms (medians over several runs).
// 2. The file path (G1c): the sample's vfx/pointcloudUpdate.glsl (first in pointcloud's update
//    stack) is read, compiled by the compiler utility and run by the pointcloud lane; an outside
//    edit of the module file rebuilds the lane; a broken module is a warning with the module
//    file's line and the lane keeps running the previous build.
// 3. G2b: a module param given as {expr} (size by life) compiles into the post kernel; the
//    probe draws the lane's quads after one dispatch and old particles cover more pixels.
// 4. VX1: two params that read the same `Value` get the same number, the one computed on the CPU;
//    another value in the uniform changes it with the same kernel.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { STAGE3_TOGGLE_PLAYWRIGHT } from '../src/shared/stage3-toggle';
import type {} from '../src/renderer/src/stage3/test-hook';
import type {} from '../src/renderer/src/stage3/vfx/dev';
import { vfxProbeInitialParticle } from '../src/renderer/src/host/vfx-module-probe';
import type { EffectModule } from '../../../packages/vfx/src/index';
import { expect, test } from './fixtures';

const MODULE = `/* rr-module
{
  "doc": "G2a e2e: pull toward the origin plus a wind.",
  "reads": ["particle.position", "particle.velocity"],
  "writes": ["particle.velocity"],
  "params": {
    "pull": {"type": "float", "default": 0.5, "doc": "Pull toward the origin (1/s^2)."},
    "wind": {"type": "vec3", "default": [0.1, 0.2, -0.3], "doc": "Wind (m/s^2)."}
  }
}
*/
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime, float pull, vec3 wind) {
    particle.velocity.xyz += (wind - particle.position.xyz * pull) * deltaTime;
}
`;
const DRAG1 = 1.5;
const DRAG2 = 4;
const PULL = 0.7;
const WIND = [0.25, 0.4, -0.15];
const DT = 1 / 60;
const TIME = 2.5;
const PERF_RUNS = 3;

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

/** The post kernel on the CPU in f32: p += v dt, Drag, module, Drag (AgeAndKill: age only). */
function cpuCopy(i: number): { position: number[]; velocity: number[] } {
  const f = Math.fround;
  const s = vfxProbeInitialParticle(i);
  const p = s.position.slice(0, 3).map((x, c) => f(f(x) + f(f(s.velocity[c]!) * f(DT))));
  const k1 = f(Math.exp(f(-DRAG1 * f(DT))));
  const k2 = f(Math.exp(f(-DRAG2 * f(DT))));
  let v = s.velocity.slice(0, 3).map((x) => f(f(x) * k1));
  v = v.map((x, c) => f(x + f(f(WIND[c]! - f(p[c]! * f(PULL))) * f(DT))));
  v = v.map((x) => f(x * k2));
  return { position: p, velocity: v };
}

test('G2a: a custom module between two built-in blocks matches a CPU copy; GPU / pipeline cost', async ({
  hook,
}) => {
  test.setTimeout(240_000);
  const { loadShaderCompiler } = await import('@render-riff/shader-compiler-wasm');
  const vfx = await import('../../../packages/vfx/src/index');
  const sc = loadShaderCompiler();
  const compiled = sc.compileVfxModule('lift', MODULE);
  expect(compiled.diagnostics).toEqual([]);
  const modules = new Map([['lift', { path: 'lift.glsl', source: MODULE, compiled }]]);
  const base = structuredClone(vfx.BUILTIN_EFFECTS.get('pointcloud')!);
  const stack = (withModule: boolean): EffectModule[] => [
    { id: 'drag1', module: 'Drag', params: { coefficient: DRAG1 } },
    ...(withModule
      ? [
          {
            id: 'lift',
            module: 'lift.glsl',
            params: { pull: PULL, wind_x: WIND[0]!, wind_y: WIND[1]!, wind_z: WIND[2]! },
          },
        ]
      : []),
    { id: 'drag2', module: 'Drag', params: { coefficient: DRAG2 } },
    { id: 'age', module: 'AgeAndKill' },
  ];
  const withMod = vfx.resolveEffect({ ...base, update: stack(true) }, modules);
  const without = vfx.resolveEffect({ ...base, update: stack(false) });
  const post = vfx.generateLaneShaders(withMod).post;
  const basePost = vfx.generateLaneShaders(without).post;
  expect(post).toContain('vm_lift_module(');

  const gpuDelta: number[] = [];
  const pipeDelta: number[] = [];
  for (const [particles, frames, runs] of [
    [4096, 5, 1],
    [1 << 20, 60, PERF_RUNS],
  ] as const) {
    for (let run = 0; run < runs; run++) {
      const r = await hook.page.evaluate(
        (spec) => window.__renderRiffTest!.graph.vfxModuleProbe(spec),
        {
          post,
          base: basePost,
          params: [...withMod.paramValues],
          particles,
          frames,
          time: TIME,
          dt: DT,
        },
      );
      console.log(
        `[g2a] ${particles} particles: pipeline ${JSON.stringify(r.pipelineMs)} gpu ${JSON.stringify(r.gpuMs)}`,
      );
      expect(r.sample.length).toBeGreaterThan(1000);
      let maxV = 0;
      let maxP = 0;
      let moved = 0;
      for (const s of r.sample) {
        const want = cpuCopy(s.index);
        for (let c = 0; c < 3; c++) {
          maxV = Math.max(maxV, Math.abs(s.velocity[c]! - want.velocity[c]!));
          maxP = Math.max(maxP, Math.abs(s.position[c]! - want.position[c]!));
          // the module's share of the velocity (vs. the same stack without it)
          const init = vfxProbeInitialParticle(s.index).velocity[c]!;
          const noModule = init * Math.exp(-DRAG1 * DT) * Math.exp(-DRAG2 * DT);
          moved = Math.max(moved, Math.abs(s.velocity[c]! - noModule));
        }
      }
      expect(maxV, `velocity vs the CPU copy (${particles})`).toBeLessThan(1e-6);
      expect(maxP, `position vs the CPU copy (${particles})`).toBeLessThan(1e-6);
      expect(moved).toBeGreaterThan(1e-3); // the module did something
      if (particles === 1 << 20) {
        pipeDelta.push(r.pipelineMs.post - r.pipelineMs.base);
        if (r.gpuMs) gpuDelta.push(r.gpuMs.post.median - r.gpuMs.base.median);
      }
    }
  }
  console.log(
    `[g2a] 1M: post GPU +${median(gpuDelta).toFixed(4)} ms, pipeline +${median(pipeDelta).toFixed(2)} ms vs no module (medians of ${PERF_RUNS})`,
  );
  if (gpuDelta.length > 0) expect(median(gpuDelta)).toBeLessThanOrEqual(0.1);
  expect(median(pipeDelta)).toBeLessThanOrEqual(3);
});

const GROW = `/* rr-module
{
  "doc": "G2b e2e: set the size.",
  "reads": [],
  "writes": ["particle.attrib"],
  "params": { "size": {"type": "float", "default": 0.004, "doc": "Size (m)."} }
}
*/
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime, float size) {
    particle.attrib.x = size;
}
`;
const GROW_EXPR = '0.1 * particle.age01';

test('G2b: an {expr} param (size by life) is compiled into the post kernel and shows in the render', async ({
  hook,
}) => {
  test.setTimeout(120_000);
  const { loadShaderCompiler } = await import('@render-riff/shader-compiler-wasm');
  const vfx = await import('../../../packages/vfx/src/index');
  const sc = loadShaderCompiler();
  const def = {
    ...structuredClone(vfx.BUILTIN_EFFECTS.get('pointcloud')!),
    update: [
      { id: 'age', module: 'AgeAndKill' },
      { id: 'grow', module: 'grow.glsl', params: { size: { expr: GROW_EXPR } } },
    ],
  };
  // the app's path: module files and expressions through loadCustomModules + compileVfxModule
  const loaded = await vfx.loadCustomModules(
    def,
    async () => GROW,
    async (id, src) => sc.compileVfxModule(id, src),
  );
  expect(loaded.errors).toEqual([]);
  const eff = vfx.resolveEffect(def, loaded.modules);
  const shaders = vfx.generateLaneShaders(eff);
  expect(shaders.post).toContain('xp_grow_size(&pt, &ctx)');
  expect(shaders.output.kind).toBe('quad');
  const lifetime = 1;
  const run = (age: number) =>
    hook.page.evaluate((spec) => window.__renderRiffTest!.graph.vfxModuleProbe(spec), {
      post: shaders.post,
      base: shaders.post,
      params: [...eff.paramValues],
      particles: 2048,
      frames: 1,
      time: TIME,
      dt: DT,
      age,
      lifetime,
      render: { code: shaders.render, size: 256, vertsPerParticle: 6 },
    });
  const young = await run(0.1);
  const old = await run(0.8);
  for (const [r, age] of [
    [young, 0.1],
    [old, 0.8],
  ] as const) {
    const want = Math.fround(0.1 * Math.fround(Math.fround(age + DT) / lifetime));
    for (const s of r.sample) expect(Math.abs(s.attrib[0]! - want)).toBeLessThan(1e-6);
  }
  console.log(`[g2b] covered px: age 0.1 -> ${young.covered}, age 0.8 -> ${old.covered}`);
  expect(young.covered!).toBeGreaterThan(100);
  expect(old.covered!).toBeGreaterThan(4 * young.covered!);
});

const TWO = `/* rr-module
{
  "doc": "VX1 e2e: store both params.",
  "reads": [],
  "writes": ["particle.attrib"],
  "params": {
    "a": {"type": "float", "default": 0, "doc": "To attrib.x."},
    "b": {"type": "float", "default": 0, "doc": "To attrib.y."}
  }
}
*/
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime, float a, float b) {
    particle.attrib.xy = vec2(a, b);
}
`;

test('VX1: two params reading one Value get the value computed on the CPU; the number is live', async ({
  hook,
}) => {
  test.setTimeout(120_000);
  const { loadShaderCompiler } = await import('@render-riff/shader-compiler-wasm');
  const vfx = await import('../../../packages/vfx/src/index');
  const sc = loadShaderCompiler();
  const def = {
    ...structuredClone(vfx.BUILTIN_EFFECTS.get('pointcloud')!),
    update: [
      { id: 'age', module: 'AgeAndKill' },
      { id: 'gain', module: 'Value', params: { value: 0.75 } },
      {
        id: 'mix',
        module: 'Value',
        params: {
          value: { expr: 'local.gain * (1.0 - particle.age01) + particle.position.x' },
        },
      },
      {
        id: 'two',
        module: 'two.glsl',
        params: { a: { expr: 'local.mix' }, b: { bind: 'local.mix' } },
      },
    ] satisfies EffectModule[] as EffectModule[],
  };
  const loaded = await vfx.loadCustomModules(
    def,
    async () => TWO,
    async (id, src) => sc.compileVfxModule(id, src),
  );
  expect(loaded.errors).toEqual([]);
  const eff = vfx.resolveEffect(def, loaded.modules);
  const { post } = vfx.generateLaneShaders(eff);
  const f = Math.fround;
  const age = 0.25;
  for (const gain of [0.75, -1.5]) {
    expect(vfx.applyLaneParam(eff, 'gain.value', gain)).toBe(true);
    const r = await hook.page.evaluate(
      (spec) => window.__renderRiffTest!.graph.vfxModuleProbe(spec),
      {
        post,
        base: post,
        params: [...eff.paramValues],
        particles: 2048,
        frames: 1,
        time: TIME,
        dt: DT,
        age,
        lifetime: 1,
      },
    );
    expect(r.sample.length).toBeGreaterThan(1000);
    let max = 0;
    for (const s of r.sample) {
      const init = vfxProbeInitialParticle(s.index);
      const x = f(f(init.position[0]!) + f(f(init.velocity[0]!) * f(DT)));
      const want = f(f(gain * f(1 - f(age + f(DT)))) + x);
      expect(s.attrib[0]).toBe(s.attrib[1]);
      max = Math.max(max, Math.abs(s.attrib[0]! - want));
    }
    expect(max, `Value vs the CPU (gain ${gain})`).toBeLessThan(1e-6);
  }
});

const LIFT = (k: string) => `/* rr-module
{
  "doc": "PointCloud update (G2a e2e edit).",
  "reads": ["particle.position", "particle.velocity"],
  "writes": ["particle.velocity"]
}
*/
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime) {
    particle.velocity.y += ${k} * deltaTime;
}
`;

test('G2a: the pointcloud lane runs vfx/pointcloudUpdate.glsl; an outside edit rebuilds it; a broken one keeps the lane', async ({
  hook,
}) => {
  test.setTimeout(120_000);
  const { editor, page, sketchRoot } = hook;
  const warnings: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'warning') warnings.push(m.text());
  });
  await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
  await page.waitForFunction(() => window.__renderRiffVfx !== undefined, null, {
    timeout: 30_000,
  });
  const lane = 'pointcloud';
  const state = () =>
    page.evaluate((id) => {
      const v = window.__renderRiffVfx!;
      if (!v.lanes().includes(id)) return null;
      return { update: v.effect(id).update.map((m) => m.module), revision: v.revision(id) };
    }, lane);
  // the sample effect file names the module first: read + compiled + rebuilt into the lane
  await expect
    .poll(async () => (await state())?.update[0] ?? null, { timeout: 30_000 })
    .toBe('pointcloudUpdate.glsl');
  await expect.poll(async () => (await state())?.revision ?? null).not.toBeNull();
  const r0 = (await state())!.revision!;

  // an outside edit of the module file (main's watcher): the lane is rebuilt
  const file = join(sketchRoot, 'vfx', 'pointcloudUpdate.glsl');
  writeFileSync(file, LIFT('0.5'));
  await expect
    .poll(async () => (await state())?.revision ?? 0, { timeout: 20_000 })
    .toBeGreaterThan(r0);
  const r1 = (await state())!.revision!;

  // broken (line 9): a warning with the module file's line; the lane keeps its build
  writeFileSync(file, LIFT('nope'));
  await expect
    .poll(() => warnings.find((w) => w.includes('pointcloudUpdate.glsl:9:')) ?? null, {
      timeout: 20_000,
    })
    .not.toBeNull();
  expect(warnings.find((w) => w.includes('pointcloudUpdate.glsl:9:'))).toContain('keep running');
  const after = await state();
  expect(after).toEqual({
    update: expect.arrayContaining(['pointcloudUpdate.glsl']),
    revision: r1,
  });

  // fixed again: rebuilt
  writeFileSync(file, LIFT('1.0'));
  await expect
    .poll(async () => (await state())?.revision ?? 0, { timeout: 20_000 })
    .toBeGreaterThan(r1);
  // the app is shared: leave the stage-3 view closed, as it was
  await editor.keyboard.press(STAGE3_TOGGLE_PLAYWRIGHT);
  await page.waitForFunction(() => window.__renderRiffStage3 === undefined, null, {
    timeout: 30_000,
  });
});
