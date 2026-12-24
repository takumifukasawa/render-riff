// R413 (review 4b completeness F1): the stage-3 view's open state survives a restart (last-good),
// its reopen at start runs under the crash-loop marker, and what the editor asks for while the
// view is closed (Lighting / Shadow / SDF params, a monitor window) waits for the view
// instead of being dropped. A fake stage-3 runtime (no GPU) records what it was given.
import { createParamSet, defineParams, reschemaParamSet, setParamAny } from '@render-riff/params';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CompileRequest } from '../../../shared/compiler-protocol';
import type { LastGood } from '../../../shared/last-good';
import type { MonitorName } from '../../../shared/monitors';
import type { Engine, EngineStatus } from '../engine/engine';
import type { Stage3Runtime } from '../stage3/stage3-runtime';
import { startEngineService } from './engine-service';
import { addFileParamSet } from './file-param-sets';
import type { EngineEvent } from './protocol';
import { createRenderHost } from './render-host';
import { attachOutputSurfaces, createOutputSurfaces } from './surfaces';
import { createInProcessTransport } from './transport';

const KNOWN = new Set(['lighting.ambient', 'shadow.bias', 'sdf.maxSteps', 'vfx.sparks.throttle']);
const runtimes: Array<{ set: ReturnType<typeof vi.fn>; disposed: boolean }> = [];
let onCreate: () => void = () => {};
vi.mock('../stage3/stage3-runtime', () => ({
  STAGE3_AUTOSHOW: false,
  createStage3Runtime: (): Stage3Runtime => {
    onCreate();
    const params: Record<string, unknown> = {};
    const set = vi.fn((id: string, v: unknown) => {
      if (!KNOWN.has(id)) return false;
      params[id] = v;
      return true;
    });
    const r = { set, disposed: false };
    runtimes.push(r);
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
      restart: () => {},
      setParam: set as unknown as Stage3Runtime['setParam'],
      readParam: () => undefined,
      iphoneFeed: () => ({ pose: null, state: 'disconnected' }),
      snapshot: () =>
        ({ params: { ...params } }) as unknown as ReturnType<Stage3Runtime['snapshot']>,
      dispose: () => void (r.disposed = true),
    };
  },
}));
vi.mock('../engine/engine', async (importActual) => {
  const actual = await importActual<Record<string, unknown>>();
  return {
    ...actual,
    getStatusEngine: () => ({ state: 'running' }) as EngineStatus,
    subscribeEngine: () => () => {},
    setMidiSourceEngine: () => {},
    getStatsEngine: () => ({ fps: 0, frames: 0, particleCount: 0, computeRevision: null }),
    initEngine: async () => {},
    startEngine: () => {},
    stopEngine: () => {},
    supersedeEngine: () => {},
  };
});

const tick = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  runtimes.length = 0;
  onCreate = () => {};
});

function lastGoodApi(doc: LastGood | null) {
  const saved: LastGood[] = [];
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  return {
    saved,
    release,
    api: {
      load: vi.fn(async () => {
        await gate;
        return doc;
      }),
      save: vi.fn(async (d: LastGood) => void saved.push(JSON.parse(JSON.stringify(d)))),
    },
  };
}

function setup(o: { lastGood?: ReturnType<typeof lastGoodApi>['api'] } = {}) {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { client, endpoint } = createInProcessTransport({
    log: { warn: () => {}, error: () => {} },
  });
  const surfaces = createOutputSurfaces();
  const compile = vi.fn(async (req: CompileRequest) => ({
    sketchPath: req.sketchPath,
    fragmentId: req.fragmentId,
    revision: req.revision,
    result: { wgsl: '/* wgsl */', diagnostics: [], map: [] } as never,
    hostError: null,
    timing: { convertMs: 1, utilityRoundTripMs: 2, ipcRoundTripMs: 3 },
    wasmLoads: 1,
  }));
  const opened: MonitorName[] = [];
  let hud: (() => void) | null = null;
  const host = createRenderHost({ gpu: undefined });
  const service = startEngineService({
    endpoint,
    host,
    engine: {} as Engine,
    surfaces,
    compiler: { compile, restart: vi.fn(async () => {}) },
    sketch: undefined,
    lastGood: o.lastGood,
    setInterval: (cb) => void (hud = cb),
    openMonitor: (name) => {
      opened.push(name);
      const target = { addEventListener: () => {}, removeEventListener: () => {} };
      return {
        name,
        canvas: { ...target, clientHeight: 540 } as unknown as HTMLCanvasElement,
        window: target as unknown as Window,
        close: () => {},
      };
    },
  });
  // the output page mounts the stage-3 canvas (Stage3Output) as soon as the view is open
  attachOutputSurfaces(surfaces, 'stage3', {} as HTMLCanvasElement);
  const events: EngineEvent[] = [];
  for (const t of ['stage3.open', 'monitor.state'] as const) client.on(t, (e) => events.push(e));
  const lastOpen = () =>
    (events.filter((e) => e.type === 'stage3.open').at(-1) as { open: boolean } | undefined)?.open;
  const monitorsOpen = () =>
    (
      events.filter((e) => e.type === 'monitor.state').at(-1) as
        Extract<EngineEvent, { type: 'monitor.state' }> | undefined
    )?.open;
  return { client, service, host, warn, opened, lastOpen, monitorsOpen, hud: () => hud?.() };
}

describe('stage-3 view open state in last-good (R413, review 4b F1)', () => {
  it('opening / closing the view is saved', async () => {
    const lg = lastGoodApi(null);
    const s = setup({ lastGood: lg.api });
    lg.release();
    await s.service.restored;
    s.client.send({ type: 'stage3.setOpen', open: true });
    await tick();
    expect(lg.saved.at(-1)!.stage3Open).toBe(true);
    s.client.send({ type: 'stage3.setOpen', open: false });
    await tick();
    expect(lg.saved.at(-1)!.stage3Open).toBe(false);
  });

  it('a first start (no last-good) keeps the view closed', async () => {
    const lg = lastGoodApi(null);
    const s = setup({ lastGood: lg.api });
    lg.release();
    await s.service.restored;
    await tick();
    expect(s.lastOpen()).toBe(false);
    expect(runtimes).toHaveLength(0);
  });

  it('a restart reopens it, with the crash-loop marker on disk before the view is built', async () => {
    const lg = lastGoodApi({ version: 1, sources: {}, params: {}, stage3Open: true });
    const s = setup({ lastGood: lg.api });
    let savedAtCreate: LastGood | undefined;
    onCreate = () => (savedAtCreate = lg.saved.at(-1));
    lg.release();
    await s.service.restored;
    await tick();
    expect(s.lastOpen()).toBe(true);
    expect(runtimes).toHaveLength(1);
    expect(savedAtCreate?.restoring).toBe(true);
    expect(savedAtCreate?.stage3Open).toBe(true);
  });

  it('a start that finds the marker keeps the view closed (it may be what crashed)', async () => {
    const lg = lastGoodApi({
      version: 1,
      sources: {},
      params: {},
      stage3Open: true,
      restoring: true,
    });
    const s = setup({ lastGood: lg.api });
    lg.release();
    await s.service.restored;
    await tick();
    expect(s.lastOpen()).toBe(false);
    expect(runtimes).toHaveLength(0);
    expect(lg.saved.at(-1)).toMatchObject({ stage3Open: false });
    expect(lg.saved.at(-1)!.restoring).toBeUndefined();
  });

  it('the editor closing the view while the file is read wins over the saved state', async () => {
    const lg = lastGoodApi({ version: 1, sources: {}, params: {}, stage3Open: true });
    const s = setup({ lastGood: lg.api });
    s.client.send({ type: 'stage3.setOpen', open: false }); // the user's choice (already closed)
    await tick();
    lg.release();
    await s.service.restored;
    await tick();
    expect(s.lastOpen()).toBe(false);
    expect(runtimes).toHaveLength(0);
  });
});

describe('edits while the stage-3 view is closed (R413, review 4b F1)', () => {
  it('Lighting / Shadow / SDF params wait for the view (live: not saved, P402)', async () => {
    const lg = lastGoodApi(null);
    const s = setup({ lastGood: lg.api });
    lg.release();
    await s.service.restored;
    s.client.send({ type: 'param.set', id: 'lighting.ambient', value: 0.75 });
    s.client.send({ type: 'param.set', id: 'shadow.bias', value: 0.004 });
    s.client.send({ type: 'param.set', id: 'sdf.maxSteps', value: 32 });
    await tick();
    expect(s.warn).not.toHaveBeenCalled();
    s.client.send({ type: 'stage3.setOpen', open: true });
    await tick();
    const set = runtimes[0]!.set;
    expect(set).toHaveBeenCalledWith('lighting.ambient', 0.75);
    expect(set).toHaveBeenCalledWith('shadow.bias', 0.004);
    expect(set).toHaveBeenCalledWith('sdf.maxSteps', 32);
    expect(lg.saved.at(-1)!.params).not.toHaveProperty('lighting.ambient'); // live (P402)
  });

  it('M3R2 C8: opening the view writes back no live value of a project file (the last HUD tick`s)', async () => {
    const s = setup();
    for (const id of ['material.a', 'post.glow']) {
      const schema = (v: number) =>
        defineParams(id, [{ id: 'level', label: 'level', type: 'float', default: v }]);
      const set = createParamSet(schema(0.2));
      addFileParamSet(s.host.post, set);
      setParamAny(set, 'level', 0.5);
      s.hud();
      reschemaParamSet(set, schema(0.7)); // the file is edited between two ticks
    }
    s.client.send({ type: 'param.set', id: 'lighting.ambient', value: 0.75 });
    s.client.send({ type: 'stage3.setOpen', open: true });
    await tick();
    const ids = runtimes[0]!.set.mock.calls.map((c) => c[0] as string);
    expect(ids).toContain('lighting.ambient');
    expect(ids.filter((id) => /^(material|post)\./.test(id))).toEqual([]);
  });

  it('a closed-view param is checked against its declaration (clamped; wrong type / unknown id refused)', async () => {
    const s = setup();
    s.client.send({ type: 'param.set', id: 'lighting.ambient', value: 99 }); // clamped to max
    s.client.send({ type: 'param.set', id: 'shadow.bias', value: 'x' as never }); // wrong type
    s.client.send({ type: 'param.set', id: 'lighting.nope', value: 1 }); // unknown
    await tick();
    expect(s.warn).toHaveBeenCalledTimes(2);
    s.client.send({ type: 'stage3.setOpen', open: true });
    await tick();
    const calls = runtimes[0]!.set.mock.calls.map((c) => c[0] as string);
    expect(calls).toContain('lighting.ambient');
    expect(calls).not.toContain('shadow.bias');
    expect(calls).not.toContain('lighting.nope');
    const ambient = runtimes[0]!.set.mock.calls.find((c) => c[0] === 'lighting.ambient')![1];
    expect(ambient).toBeLessThan(99);
  });

  it('a monitor window asked for while the view is closed opens with the view', async () => {
    const s = setup();
    s.client.send({ type: 'monitor.setOpen', monitor: 'game', open: true });
    await tick();
    expect(s.opened).toEqual([]);
    expect(s.monitorsOpen()).toEqual({ game: false });
    s.client.send({ type: 'stage3.setOpen', open: true });
    await tick();
    expect(s.opened).toEqual(['game']);
    expect(s.monitorsOpen()).toEqual({ game: true });
  });

  it('a monitor request withdrawn before the view opens is not opened', async () => {
    const s = setup();
    s.client.send({ type: 'monitor.setOpen', monitor: 'game', open: true });
    s.client.send({ type: 'monitor.setOpen', monitor: 'game', open: false });
    await tick();
    s.client.send({ type: 'stage3.setOpen', open: true });
    await tick();
    expect(s.opened).toEqual([]);
  });
});
