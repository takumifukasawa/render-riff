// Controller + real Engine (fake WebGPU, manual frames): the revision bookkeeping
// across both, with a fake compiler host. G2c: the "WGSL" is the freeParticles lane's post kernel
// (the built-in one + the text as a marker comment, so each revision's kernel is told apart).
import { describe, expect, it, vi } from 'vitest';
import { generateLaneShaders, type CompiledVfxModule } from '@render-riff/vfx';
import { resolveFreeEffect } from '../host/free-particles-apply';
import defaultGlsl from '../fixtures/acceleration-default.glsl?raw';
import defaultModule from '../fixtures/free-acceleration-default.json';
import type { CompileRequest, CompileResponse } from '../../../shared/compiler-protocol';
import {
  createEngine,
  initEngine,
  startEngine,
  applyComputeEngine,
  supersedeEngine,
  getStatsEngine,
} from '../engine/engine';
import { fakeFrames, fakeGpu } from '../engine/testing/fake-gpu';
import { createApplyController } from './apply-controller';

vi.stubGlobal('GPUBufferUsage', {
  MAP_READ: 1,
  COPY_SRC: 4,
  COPY_DST: 8,
  UNIFORM: 64,
  STORAGE: 128,
  INDIRECT: 256,
  QUERY_RESOLVE: 512,
});
vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
vi.stubGlobal('GPUMapMode', { READ: 1 });
vi.stubGlobal('GPUTextureUsage', { COPY_DST: 2, TEXTURE_BINDING: 4 });

const effect = (() => {
  const r = resolveFreeEffect(defaultGlsl, defaultModule as unknown as CompiledVfxModule);
  if (!r.ok) throw new Error(r.errors.join('\n'));
  return r.effect;
})();
const INITIAL = generateLaneShaders(effect).post;
const kernel = (code: string) => `${INITIAL}\n${code}`;
const quiet = { log: () => {}, warn: () => {}, error: () => {}, info: () => {} };
const flush = () => new Promise((r) => setTimeout(r, 0));

/** Fake compiler host: `BAD` fails in Naga, anything else compiles to itself. */
function respond(req: CompileRequest): CompileResponse {
  const bad = req.code.includes('BAD');
  return {
    sketchPath: req.sketchPath,
    fragmentId: req.fragmentId,
    revision: req.revision,
    result: {
      ok: !bad,
      wgsl: bad ? null : kernel(req.code),
      map: [],
      diagnostics: bad ? [{ stage: 'parse', message: 'nope', location: null }] : [],
      assembledGlsl: '',
      fragments: [],
    },
    hostError: null,
    timing: { convertMs: 0, utilityRoundTripMs: 0, ipcRoundTripMs: 0 },
    wasmLoads: 1,
  };
}

async function setup() {
  const g = fakeGpu();
  const f = fakeFrames();
  const engine = createEngine({
    initialLane: { effect, post: null },
    gpu: g.gpu,
    requestFrame: f.requestFrame,
    cancelFrame: f.cancelFrame,
    log: quiet,
  });
  await initEngine(engine, g.canvas);
  startEngine(engine);
  const ctl = createApplyController({
    compile: async (req) => respond(req),
    applyCompute: (wgsl, revision) => applyComputeEngine(engine, { effect, post: wgsl }, revision),
    supersede: (revision) => supersedeEngine(engine, 'compute', revision),
    onDiagnostics: () => {},
    sketchPath: 'default',
    displayPath: 'sketches/default/acceleration.glsl',
    log: quiet,
  });
  /** The last post kernel a lane step used (only post holds the module functions). */
  const lastCompute = () =>
    (g.computeSetPipeline as { code: string }[])
      .filter((p) => p.code.includes('vm_acceleration_module'))
      .at(-1);
  return { g, f, engine, ctl, lastCompute };
}

describe('apply controller + engine', () => {
  it('older good then newer bad: the superseded good revision never goes live', async () => {
    const { g, f, engine, ctl, lastCompute } = await setup();
    const open = g.gate(kernel('/* A */'));
    const a = ctl.apply('/* A */');
    await flush(); // A compiled, building in the engine
    const b = await ctl.apply('BAD');
    expect(b.status).toBe('compile-failed');
    open();
    await flush();
    f.tick();
    expect((await a).status).toBe('stale');
    f.tick();
    expect(lastCompute()?.code).toBe(INITIAL);
    expect(getStatsEngine(engine).computeRevision).toBeNull();
  });

  it('same race issued from afterEngineCall (as the E2E does)', async () => {
    const { f, engine, ctl, lastCompute } = await setup();
    let b: Promise<{ status: string }> | null = null;
    const a = ctl.apply('/* A */', { afterEngineCall: () => (b = ctl.apply('BAD')) });
    await flush();
    f.tick();
    expect((await b!).status).toBe('compile-failed');
    expect((await a).status).toBe('stale');
    f.tick();
    expect(lastCompute()?.code).toBe(INITIAL);
    expect(getStatsEngine(engine).computeRevision).toBeNull();
  });

  it('the next good revision after a failed one applies', async () => {
    const { f, engine, ctl, lastCompute } = await setup();
    expect((await ctl.apply('BAD')).status).toBe('compile-failed');
    const c = ctl.apply('/* C */');
    await flush();
    f.tick();
    expect((await c).status).toBe('applied');
    expect(lastCompute()?.code).toBe(kernel('/* C */'));
    expect(getStatsEngine(engine).computeRevision).toBe(2);
  });
});
