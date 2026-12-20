// Controller + real Engine (fake WebGPU, manual frames): the revision bookkeeping
// across both, with a fake compiler host.
import { describe, expect, it } from 'vitest';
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

const INITIAL = '/* initial compute */';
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
      wgsl: bad ? null : req.code,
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
    initialComputeWgsl: INITIAL,
    particleCount: 1000,
    gpu: g.gpu,
    requestFrame: f.requestFrame,
    cancelFrame: f.cancelFrame,
    log: quiet,
  });
  await initEngine(engine, g.canvas);
  startEngine(engine);
  const ctl = createApplyController({
    compile: async (req) => respond(req),
    applyCompute: (wgsl, revision) => applyComputeEngine(engine, wgsl, revision),
    supersede: (revision) => supersedeEngine(engine, 'compute', revision),
    onDiagnostics: () => {},
    sketchPath: 'default',
    displayPath: 'sketches/default/acceleration.glsl',
    log: quiet,
  });
  const lastCompute = () => g.computeSetPipeline.at(-1) as { code: string } | undefined;
  return { g, f, engine, ctl, lastCompute };
}

describe('apply controller + engine', () => {
  it('older good then newer bad: the superseded good revision never goes live', async () => {
    const { g, f, engine, ctl, lastCompute } = await setup();
    const open = g.gate('/* A */');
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
    expect(lastCompute()?.code).toBe('/* C */');
    expect(getStatsEngine(engine).computeRevision).toBe(2);
  });
});
