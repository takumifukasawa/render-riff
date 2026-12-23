// R401 review fixes on the engine service that need fakes of its collaborators: a fake stage-3
// runtime (its params change without a HUD tick), the measure runner, the host's pass reset.
import { afterEach, describe, expect, it, vi } from 'vitest';
// G2c: the stage-1 apply compiles the acceleration as the freeParticles module file; the stub
// compiler answers with the built-in module (any text resolves to the effect).
import FREE_MODULE_JSON from '../fixtures/free-acceleration-default.json';
import type { VfxModuleResult } from '@render-riff/shader-compiler-wasm/types';
const FREE_MODULE = FREE_MODULE_JSON as unknown as VfxModuleResult;
import type { CompileRequest } from '../../../shared/compiler-protocol';
import type { Engine, EngineStatus } from '../engine/engine';
import type { Stage3Runtime } from '../stage3/stage3-runtime';
import { startEngineService, MAX_MEASURE_COUNT } from './engine-service';
import { createRenderHost } from './render-host';
import { attachOutputSurfaces, createOutputSurfaces } from './surfaces';
import { createInProcessTransport } from './transport';

const runtimes: Array<{
  params: Record<string, number>;
  set: ReturnType<typeof vi.fn>;
  restart: ReturnType<typeof vi.fn>;
}> = [];
vi.mock('../stage3/stage3-runtime', () => ({
  STAGE3_AUTOSHOW: false,
  createStage3Runtime: (): Stage3Runtime => {
    const params: Record<string, number> = { 'vfx.sparks.throttle': 1 };
    const set = vi.fn((id: string, v: number) => {
      params[id] = v;
      return true;
    });
    // C403: the runtime's own restart puts its params back as created
    const restart = vi.fn(() => void (params['vfx.sparks.throttle'] = 1));
    runtimes.push({ params, set, restart });
    return {
      input: () => {},
      pendingShaders: () => [],
      setGameMonitor: () => {},
      setSceneSurfaces: () => {},
      setGameTabSurface: () => {},
      sceneInput: () => {},
      setSceneSettings: () => {},
      boostScene: () => {},
      setOrientationMode: () => {},
      fieldAction: () => {},
      reanchorFree: () => {},
      resetParticles: () => {},
      clearBursts: () => {},
      captureLive: () => false,
      burstVfx: () => false,
      restart,
      setParam: set as unknown as Stage3Runtime['setParam'],
      readParam: () => undefined,
      canonicalParamId: (id) => (id === 'vfx.free-particles.throttle' ? 'vfx.sparks.throttle' : id),
      iphoneFeed: () => ({ pose: null, state: 'disconnected' }),
      snapshot: () =>
        ({ params: { ...params } }) as unknown as ReturnType<Stage3Runtime['snapshot']>,
      dispose: () => {},
    };
  },
}));
const runMeasure = vi.fn(async () => {});
vi.mock('../live/measure', async (importActual) => ({
  ...(await importActual<typeof import('../live/measure')>()),
  runMeasure: (...a: unknown[]) => runMeasure(...(a as [])),
}));
const resetFailed = vi.fn();
vi.mock('./render-host', async (importActual) => ({
  ...(await importActual<typeof import('./render-host')>()),
  resetFailedPassesRenderHost: (...a: unknown[]) => resetFailed(...(a as [])),
}));
vi.mock('../engine/engine', async (importActual) => {
  const actual = await importActual<Record<string, unknown>>();
  return {
    ...actual,
    getStatusEngine: () => ({ state: 'idle' }) as EngineStatus,
    subscribeEngine: () => () => {},
    setMidiSourceEngine: () => {},
    getStatsEngine: () => ({ fps: 0, frames: 0, particleCount: 0, computeRevision: null }),
    initEngine: async () => {},
    startEngine: () => {},
    stopEngine: () => {},
    supersedeEngine: () => {},
    applyComputeEngine: async (_e: unknown, _w: string, revision: number) => ({
      kind: 'compute',
      revision,
      status: 'applied',
      messages: [],
      pipelineError: null,
      timings: { moduleMs: 0, compilationInfoMs: 0, pipelineMs: 0, firstFrameAt: 1 },
      deviceLost: null,
    }),
  };
});

const tick = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  runtimes.length = 0;
  runMeasure.mockClear();
  resetFailed.mockClear();
});

function setup(o: { devMeasure?: boolean } = {}) {
  const warn = vi.fn();
  const { client, endpoint } = createInProcessTransport({ log: { warn, error: () => {} } });
  const surfaces = createOutputSurfaces();
  const compile = vi.fn(async (req: CompileRequest) => ({
    sketchPath: req.sketchPath,
    fragmentId: req.fragmentId,
    revision: req.revision,
    result: { wgsl: '/* wgsl */', diagnostics: [], map: [] } as never,
    vfxModule: FREE_MODULE,
    hostError: null,
    timing: { convertMs: 1, utilityRoundTripMs: 2, ipcRoundTripMs: 3 },
    wasmLoads: 1,
  }));
  const service = startEngineService({
    endpoint,
    host: createRenderHost({ gpu: undefined }),
    engine: {} as Engine,
    surfaces,
    compiler: { compile, restart: vi.fn(async () => {}) },
    sketch: undefined,
    stage3Open: false,
    setInterval: () => {},
    ...(o.devMeasure === undefined ? {} : { devMeasure: o.devMeasure }),
  });
  attachOutputSurfaces(surfaces, 'stage3', {} as HTMLCanvasElement);
  return { client, service, warn };
}

describe('engine service (R401)', () => {
  it('closing the stage-3 view keeps its params as they are at close, not as of the last tick', async () => {
    const s = setup();
    s.client.send({ type: 'stage3.setOpen', open: true });
    await tick();
    expect(runtimes).toHaveLength(1);
    runtimes[0]!.params['vfx.sparks.throttle'] = 0.25; // e.g. MIDI, between two HUD ticks
    s.client.send({ type: 'stage3.setOpen', open: false });
    s.client.send({ type: 'stage3.setOpen', open: true });
    await tick();
    expect(runtimes).toHaveLength(2);
    expect(runtimes[1]!.set).toHaveBeenCalledWith('vfx.sparks.throttle', 0.25);
  });

  it('FU3: a second id the HUD shows is not kept: only the param it leads to', async () => {
    const s = setup();
    s.client.send({ type: 'stage3.setOpen', open: true });
    await tick();
    runtimes[0]!.params['vfx.free-particles.throttle'] = 0.25; // = vfx.sparks.throttle in the mock
    s.client.send({ type: 'stage3.setOpen', open: false });
    s.client.send({ type: 'stage3.setOpen', open: true });
    await tick();
    expect(runtimes[1]!.set).toHaveBeenCalledWith('vfx.sparks.throttle', 1);
    expect(runtimes[1]!.set).not.toHaveBeenCalledWith(
      'vfx.free-particles.throttle',
      expect.anything(),
    );
  });

  it('C403 scene.restart: the open view restarts itself; a later reopen does not bring the old value back', async () => {
    const s = setup();
    s.client.send({ type: 'stage3.setOpen', open: true });
    await tick();
    runtimes[0]!.params['vfx.sparks.throttle'] = 0.25;
    s.client.send({ type: 'stage3.setOpen', open: false });
    s.client.send({ type: 'stage3.setOpen', open: true }); // 0.25 kept across a reopen (R401)
    await tick();
    expect(runtimes[1]!.set).toHaveBeenCalledWith('vfx.sparks.throttle', 0.25);
    s.client.send({ type: 'scene.restart' });
    await tick();
    expect(runtimes[1]!.restart).toHaveBeenCalledTimes(1);
    s.client.send({ type: 'stage3.setOpen', open: false });
    s.client.send({ type: 'stage3.setOpen', open: true });
    await tick();
    expect(runtimes[2]!.set).not.toHaveBeenCalledWith('vfx.sparks.throttle', 0.25);
  });

  it('dev.measure does not exist outside measure builds', async () => {
    const s = setup();
    s.client.send({ type: 'dev.measure', count: 5 });
    await tick();
    expect(runMeasure).not.toHaveBeenCalled();
    expect(s.warn).toHaveBeenCalledWith(
      expect.stringMatching(/no handler for command dev\.measure/),
    );
  });

  it('dev.measure (measure build) takes only an integer count in 1..MAX_MEASURE_COUNT', async () => {
    const s = setup({ devMeasure: true });
    for (const count of [0, -1, 2.5, Number.NaN, MAX_MEASURE_COUNT + 1, 1e9])
      s.client.send({ type: 'dev.measure', count });
    await tick();
    expect(runMeasure).not.toHaveBeenCalled();
    s.client.send({ type: 'dev.measure', count: 3 });
    await tick();
    expect(runMeasure).toHaveBeenCalledTimes(1);
    expect((runMeasure.mock.calls[0] as unknown[])[1]).toBe(3);
  });

  it('a successful apply gives passes disabled by a throw another try', async () => {
    const s = setup();
    const r = await s.client.request('function.apply', {
      id: 'free-particles.acceleration',
      text: '// fixed',
    });
    expect(r.status).toBe('applied');
    expect(resetFailed).toHaveBeenCalledTimes(1);
  });
});
