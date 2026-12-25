import {
  defineComponent,
  defineModule,
  moduleRegistry,
  postProcessData,
  registerModule,
  resetScriptWarn,
  scriptWarn,
  type Scene,
} from '@render-riff/scene';
import { afterEach, describe, expect, it, vi } from 'vitest';
// G2c: the stage-1 apply compiles the acceleration as the freeParticles module file; the stub
// compiler answers with the built-in module (any text resolves to the effect).
import {
  FREE_PARTICLES_VFX,
  accelerationModuleSource,
  createVfxLayer,
  effectTemplate,
  laneDefVfxLayer,
  serializeEffectFile,
} from '@render-riff/vfx';
import {
  createParamSet,
  defineParams,
  holdParam,
  resolveParam,
  writeHeldParam,
} from '@render-riff/params';
import { createMidiInput } from '../midi/midi-input';
import { createStage3Runtime } from '../stage3/stage3-runtime';
import { createVfxDocs } from '../stage3/vfx/vfx-docs';
import { runVfxCall } from '../api/output/vfx';
import FREE_MODULE_JSON from '../fixtures/free-acceleration-default.json';
import type { VfxModuleResult } from '@render-riff/shader-compiler-wasm/types';
const FREE_MODULE = FREE_MODULE_JSON as unknown as VfxModuleResult;
import { loadShaderCompiler } from '@render-riff/shader-compiler-wasm';
import { effectModulesLoader } from '../stage3/vfx/module-files';
import { applyModuleText, applyVfxOps, readVfxDoc } from '../stage3/vfx/vfx-docs';
import type { CompileRequest } from '../../../shared/compiler-protocol';
import type { LastGood } from '../../../shared/last-good';
import type { FolderWatchHandlers, PreloadApi } from '../../../shared/preload-api';
import type { Engine, EngineStatus } from '../engine/engine';
import { resetActiveField } from '../stage3/field/active-field';
import {
  effectModulesForLane,
  resetActiveVfxLayer,
  setActiveVfxLayer,
} from '../stage3/vfx/active-layer';
import { rebuildActiveFreeEffect } from './free-particles-effect';
import { freeLaneRun } from './free-particles-source';
import type { MonitorName } from '../../../shared/monitors';
import type { EngineEvent } from './protocol';
import { addFileParamSet } from './file-param-sets';
import { createRenderHost, statsRenderHost } from './render-host';
import { describeGraphRenderHost } from './graph-describe';
import {
  AUTO_LOAD_STABLE_FRAMES,
  RESTORE_STABLE_FRAMES,
  startEngineService,
  editorSources,
} from './engine-service';
import { createOutputSurfaces, attachOutputSurfaces, canvasOutputSurfaces } from './surfaces';
import {
  createEngineClient,
  createInProcessPorts,
  createInProcessTransport,
  type EngineEndpoint,
} from './transport';
import type { EngineServiceDeps, MidiSource } from './engine-service';
import type { RemoteInputMessage, RemoteOpenMessage } from '@render-riff/frame-format';
import type { RemoteLayoutState } from '../../../shared/remote/layout';
import {
  primaryAnd,
  roleDataOf,
  rolePathOf,
  roleSpec,
  rot,
  testEntity,
} from '@render-riff/scene/src/test-builders';

// The service is driven with a stub engine (stubEngine below): route the Engine functions
// (`<method>Engine(engine, ...)`) to the stub's member of the same name.
vi.mock('../engine/engine', async (importActual) => {
  const actual = await importActual<Record<string, unknown>>();
  const out: Record<string, unknown> = { ...actual };
  for (const [k, v] of Object.entries(actual)) {
    if (typeof v !== 'function' || !k.endsWith('Engine') || k === 'createEngine') continue;
    const member = k.slice(0, -'Engine'.length);
    out[k] = (e: Record<string, unknown>, ...a: unknown[]) =>
      typeof e[member] === 'function'
        ? (e[member] as (...x: unknown[]) => unknown)(...a)
        : (v as (...x: unknown[]) => unknown)(e, ...a);
  }
  return out;
});

// F3-2: count the describe calls (the routed request builds it; nothing else does)
vi.mock('./graph-describe', async (importActual) => {
  const actual = await importActual<typeof import('./graph-describe')>();
  return { ...actual, describeGraphRenderHost: vi.fn(actual.describeGraphRenderHost) };
});

vi.mock('../stage3/stage3-runtime', async (importActual) => {
  const actual = await importActual<typeof import('../stage3/stage3-runtime')>();
  return { ...actual, createStage3Runtime: vi.fn(actual.createStage3Runtime) };
});

const tick = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  resetActiveVfxLayer();
  resetActiveField();
});

function stubEngine() {
  let midi: (() => ArrayLike<number>) | null = null;
  let listener: ((s: EngineStatus) => void) | null = null;
  const engine = {
    particleCount: 1000,
    setMidiSource: vi.fn((s: () => ArrayLike<number>) => void (midi = s)),
    getStatus: () => ({ state: 'idle' }) as EngineStatus,
    subscribe: (l: (s: EngineStatus) => void) => {
      listener = l;
      return () => {};
    },
    init: vi.fn(async () => {}),
    start: vi.fn(),
    stop: vi.fn(),
    getStats: () => ({
      fps: 120,
      frames: 7,
      computeRevision: null,
      renderRevision: null,
      particleCount: 1000,
      width: 1,
      height: 1,
      reseeds: 2,
    }),
    resetParticles: vi.fn(() => true),
    applyCompute: vi.fn(),
    supersede: vi.fn(),
    setFreeParticlesPaused: vi.fn(),
    getFreeParticles: () => null,
  };
  return {
    engine: engine as unknown as Engine,
    raw: engine,
    midi: () => midi?.(),
    emitStatus: (s: EngineStatus) => listener?.(s),
  };
}

function fakeTarget() {
  const listeners = new Map<string, Set<(e: unknown) => void>>();
  return {
    listeners,
    addEventListener: (t: string, l: (e: unknown) => void) => {
      if (!listeners.has(t)) listeners.set(t, new Set());
      listeners.get(t)!.add(l);
    },
    removeEventListener: (t: string, l: (e: unknown) => void) => void listeners.get(t)?.delete(l),
    fire: (t: string, e: unknown) => {
      for (const l of [...(listeners.get(t) ?? [])]) l(e);
    },
  };
}

function fakeMonitor(name: MonitorName, onClosed: () => void) {
  const canvas = { ...fakeTarget(), clientHeight: 540 };
  const win = fakeTarget();
  const close = vi.fn();
  return {
    m: {
      name,
      canvas: canvas as unknown as HTMLCanvasElement,
      window: win as unknown as Window,
      close,
    },
    canvas,
    win,
    close,
    onClosed,
  };
}

/** A minimal output-side MIDI input: `feed` sets the 16 slots and notifies the service. */
function fakeMidiSource() {
  const slots = new Float32Array(16);
  const cbs = new Set<(s: Float32Array) => void>();
  const src = {
    slots,
    onMidiSlots: (cb: (s: Float32Array) => void) => {
      cbs.add(cb);
      return () => void cbs.delete(cb);
    },
    onSlotsReset: () => () => {},
    getState: () => ({ status: 'ready' as const, devices: [], mapping: [], learning: null }),
    subscribe: () => () => {},
    startLearn: () => {},
    cancelLearn: () => {},
    resetMapping: () => {},
    receive: vi.fn(),
  };
  return {
    source: src as unknown as MidiSource,
    feed: (values: ArrayLike<number>) => {
      for (let i = 0; i < 16; i++) slots[i] = values[i] ?? 0;
      for (const cb of [...cbs]) cb(slots);
    },
  };
}

function setup(
  o: {
    ok?: boolean;
    /** Compile with this compiler (the real WASM one) instead of answering with a fixed module. */
    compileModule?: (id: string, source: string) => VfxModuleResult;
    lastGood?: PreloadApi['lastGood'];
    sessionValues?: PreloadApi['sessionValues'];
    midi?: MidiSource;
    midiTargets?: EngineServiceDeps['midiTargets'];
    stage3Open?: boolean;
    sketch?: PreloadApi['sketch'];
    gpu?: GPU;
    acquireDevice?: boolean;
    freeEffect?: EngineServiceDeps['freeEffect'];
    remote?: EngineServiceDeps['remote'];
    vfx?: EngineServiceDeps['vfx'];
  } = {},
) {
  const { client, endpoint } = createInProcessTransport({
    log: { warn: () => {}, error: () => {} },
  });
  const e = stubEngine();
  const surfaces = createOutputSurfaces();
  const monitors: ReturnType<typeof fakeMonitor>[] = [];
  let hudTick: (() => void) | null = null;
  // The compiler host is down: the stage-1 apply ends as 'host-error' with one Host diagnostic.
  const compile = vi.fn(async (req: CompileRequest) => ({
    sketchPath: req.sketchPath,
    fragmentId: req.fragmentId,
    revision: req.revision,
    result: (o.ok ? { wgsl: '/* wgsl */', diagnostics: [], map: [] } : null) as never,
    ...(o.ok
      ? {
          vfxModule:
            o.compileModule?.(req.fragmentId.slice('vfxModule:'.length), req.code) ?? FREE_MODULE,
        }
      : {}),
    hostError: o.ok ? null : 'utility crashed',
    timing: { convertMs: 1, utilityRoundTripMs: 2, ipcRoundTripMs: 3 },
    wasmLoads: 1,
  }));
  const host = createRenderHost({ gpu: o.gpu });
  if (o.ok) {
    e.raw.applyCompute.mockResolvedValue({
      kind: 'compute',
      revision: 1,
      status: 'applied',
      messages: [],
      pipelineError: null,
      timings: { moduleMs: 0, compilationInfoMs: 0, pipelineMs: 0, firstFrameAt: 1 },
      deviceLost: null,
    });
  }
  const defaultMidi = fakeMidiSource();
  const service = startEngineService({
    endpoint,
    host,
    engine: e.engine,
    surfaces,
    compiler: { compile, restart: vi.fn(async () => {}) },
    sketch: o.sketch,
    stage3Open: o.stage3Open ?? false,
    lastGood: o.lastGood,
    sessionValues: o.sessionValues,
    setInterval: (cb) => void (hudTick = cb),
    midi: o.midi ?? defaultMidi.source,
    ...(o.midiTargets ? { midiTargets: o.midiTargets } : {}),
    acquireDevice: o.acquireDevice,
    ...(o.freeEffect ? { freeEffect: o.freeEffect } : {}),
    ...(o.remote ? { remote: o.remote } : {}),
    ...(o.vfx ? { vfx: o.vfx } : {}),
    openMonitor: (name, mo) => {
      const f = fakeMonitor(name, mo.onClosed);
      monitors.push(f);
      return f.m;
    },
  });
  const events: EngineEvent[] = [];
  for (const t of [
    'engine.status',
    'hud.tick',
    'stage3.open',
    'function.diagnostics',
    'monitor.state',
  ] as const)
    client.on(t, (ev) => events.push(ev));
  return {
    client,
    endpoint,
    service,
    surfaces,
    events,
    e,
    compile,
    host,
    monitors,
    feedMidi: defaultMidi.feed,
    hud: () => hudTick?.(),
  };
}

/** A second window connecting to the service's endpoint (the editor after a reload). */
function connectEditor(endpoint: EngineEndpoint) {
  const [ui, engine] = createInProcessPorts();
  const client = createEngineClient(ui);
  const got: EngineEvent[] = [];
  ui.onMessage((env) => {
    if (env.kind === 'event') got.push(env.msg);
  });
  endpoint.connect(engine);
  return {
    client,
    types: () => got.map((e) => e.type),
    last: (t: EngineEvent['type']) => [...got].reverse().find((e) => e.type === t),
  };
}

describe('engine service (engine side of the protocol)', () => {
  it('announces status and the stage-3 open state; status changes become events', async () => {
    const s = setup();
    await tick();
    expect(s.events.map((e) => e.type)).toEqual(['engine.status', 'stage3.open', 'monitor.state']);
    s.e.emitStatus({ state: 'running' });
    await tick();
    expect(s.events.at(-1)).toEqual({ type: 'engine.status', status: { state: 'running' } });
  });

  it('SV02a: sceneView.state is kept for the Scene view frames (a malformed one is refused)', async () => {
    const s = setup();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const state = {
      selected: ['a'],
      tool: 'move' as const,
      space: 'world' as const,
      gizmos: true,
      hover: null,
      active: null,
      piloted: null,
      viewport: { width: 640, height: 360 },
    };
    s.client.send({ type: 'sceneView.state', state });
    await tick();
    expect(s.service.sceneTab()).toMatchObject({ partsStates: 1, partsFrames: 0, parts: null });
    s.client.send({ type: 'sceneView.state', state: { ...state, tool: 'shear' as never } });
    await tick();
    expect(s.service.sceneTab().partsStates).toBe(1);
    expect(warn).toHaveBeenCalledWith('[engine] sceneView.state refused (malformed)');
    warn.mockRestore();
  });

  it('TBR3a: editor.selection sets the effective-values selection with no Scene view state; it wins over the Scene view one', async () => {
    const s = setup();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(s.service.effectiveSelection()).toBeNull();
    s.client.send({ type: 'editor.selection', selected: ['a'] });
    await tick();
    expect(s.service.sceneViewState()).toBe('tabClosed');
    expect(s.service.effectiveSelection()).toEqual(['a']);
    s.client.send({ type: 'editor.selection', selected: [3] as never });
    await tick();
    expect(warn).toHaveBeenCalledWith('[engine] editor.selection refused (malformed)');
    expect(s.service.effectiveSelection()).toEqual(['a']);
    s.client.send({
      type: 'sceneView.state',
      state: {
        selected: ['b'],
        tool: 'move',
        space: 'world',
        gizmos: true,
        hover: null,
        active: null,
        piloted: null,
        viewport: { width: 640, height: 360 },
      },
    });
    await tick();
    expect(s.service.effectiveSelection()).toEqual(['a']);
    warn.mockRestore();
  });

  it('RR3 L5: the editor link dropping forgets its selection (no computing for a gone editor)', async () => {
    const s = setup();
    s.client.send({ type: 'editor.selection', selected: ['a'] });
    await tick();
    expect(s.service.effectiveSelection()).toEqual(['a']);
    s.service.linkSceneTab(null);
    expect(s.service.effectiveSelection()).toBeNull();
    s.client.send({ type: 'editor.selection', selected: ['b'] });
    await tick();
    expect(s.service.effectiveSelection()).toEqual(['b']);
  });

  it('stage3.setOpen sets the open state (engine-side truth) and emits it once per change', async () => {
    const s = setup();
    s.client.send({ type: 'stage3.setOpen', open: true });
    s.client.send({ type: 'stage3.setOpen', open: true }); // already open: no event
    s.client.send({ type: 'stage3.setOpen', open: false });
    await tick();
    const open = s.events.filter((e) => e.type === 'stage3.open');
    expect(open.map((e) => (e as { open: boolean }).open)).toEqual([false, true, false]);
  });

  it('FR1: a stage-3 view that cannot be made is logged; opening it again tries again', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const s = setup();
    attachOutputSurfaces(s.surfaces, 'stage3', { width: 16, height: 9 } as HTMLCanvasElement);
    vi.mocked(createStage3Runtime).mockImplementationOnce(() => {
      throw new Error('no view');
    });
    const setOpen = async (open: boolean) => {
      s.client.send({ type: 'stage3.setOpen', open });
      await tick();
      return s.service.stage3() !== null;
    };
    expect(await setOpen(true)).toBe(false);
    expect(error.mock.calls.flat().map(String)).toContain('Error: no view');
    expect(s.e.engine.freePaused).toBeFalsy();
    expect(await setOpen(false)).toBe(false);
    expect(await setOpen(true)).toBe(true);
    expect(await setOpen(false)).toBe(false);
    const open = s.events.filter((e) => e.type === 'stage3.open');
    expect(open.map((e) => (e as { open: boolean }).open)).toEqual([
      false,
      true,
      false,
      true,
      false,
    ]);
    error.mockRestore();
  });

  it('the stage-1 surface starts / stops the Engine', async () => {
    const s = setup();
    const canvas = {} as HTMLCanvasElement;
    const detach = attachOutputSurfaces(s.surfaces, 'stage1', canvas);
    expect(s.e.raw.init).toHaveBeenCalledWith(canvas);
    expect(s.e.raw.start).toHaveBeenCalled();
    detach();
    expect(s.e.raw.stop).toHaveBeenCalled();
  });

  it('function.apply: field / module edits are queued while the stage-3 view is closed; lane updates are gone (G2a-2)', async () => {
    const s = setup();
    // G2a-2: a module file applies through the effect documents (none in this window yet)
    const mod = await s.client.request('function.apply', {
      id: 'vfxModule.pointcloudUpdate',
      text: '//',
    });
    expect(mod.status).toBe('queued');
    await expect(
      s.client.request('function.apply', { id: 'vfx.pointcloud.update', text: '//' }),
    ).rejects.toThrow(/unknown function/);
    const field = await s.client.request('function.apply', { id: 'field.fieldUpdate', text: '//' });
    expect(field.status).toBe('queued');
    await expect(s.client.request('function.apply', { id: 'nope', text: '' })).rejects.toThrow(
      /unknown function/,
    );
  });

  it('function.apply on the stage-1 function compiles on the engine side and answers with revision + diagnostics', async () => {
    const s = setup();
    const r = await s.client.request('function.apply', {
      id: 'free-particles.acceleration',
      text: 'vec3 acceleration(vec3 p, vec3 v, float t) { return vec3(0.0); }',
    });
    expect(s.compile).toHaveBeenCalledTimes(1);
    expect(r.id).toBe('free-particles.acceleration');
    expect(r.revision).toBe(1);
    expect(r.status).toBe('host-error');
    expect(r.diagnostics![0]!.message).toContain('utility crashed');
    // diagnostics were also announced as an event, before the reply
    expect(s.events.some((e) => e.type === 'function.diagnostics')).toBe(true);
  });

  it('F6-3: export.shaders reports the stage-1 compile the output sent (failed here: host error)', async () => {
    const s = setup();
    expect(await s.client.request('export.shaders', {})).toEqual({ table: {}, problems: [] });
    await s.client.request('function.apply', {
      id: 'free-particles.acceleration',
      text: 'vec3 acceleration(vec3 p, vec3 v, float t) { return vec3(0.0); }',
    });
    const r = await s.client.request('export.shaders', {});
    expect(r.table).toEqual({});
    expect(r.problems).toEqual([
      expect.objectContaining({
        type: 'compile-failed',
        // G2c: the function is compiled as the freeParticles lane's module file (free-particles-apply.ts)
        kind: 'vfxModule',
        id: 'acceleration',
        message: 'utility crashed',
      }),
    ]);
  });

  it('F6-8: export.settings answers the resolution, function defaults and shipped effects', async () => {
    const s = setup();
    const r = await s.client.request('export.settings', {});
    expect(typeof r.resolution).toBe('string');
    expect(r).toMatchObject({ stage3: false, compiling: 0 });
    expect(r.limits).toEqual({}); // the default pool fits the WebGPU defaults
    expect(r.functions.find((f) => f.id === 'field.fieldUpdate')).toMatchObject({
      path: 'field/fieldUpdate.glsl',
    });
    expect(r.functions.find((f) => f.id === 'field.fieldUpdate')!.defaultText).not.toBe('');
    expect(r.effects.map((e) => e.path)).toContain('vfx/pointcloud.vfx.json');
    expect(JSON.parse(r.effects[0]!.text)).toMatchObject({ id: r.effects[0]!.id });
  });

  it('RX1: export.ready waits for what the view still has to send, then for the compiles, failed ones too', async () => {
    const s = setup();
    const ready = () => s.client.request('export.ready', {});
    await tick();
    expect(await ready()).toEqual({ stage3: false, compiling: 0, pending: [] });
    attachOutputSurfaces(s.surfaces, 'stage3', { width: 16, height: 9 } as HTMLCanvasElement);
    s.client.send({ type: 'stage3.setOpen', open: true });
    await tick();
    // no GPU here: the field never runs, so its shader was never sent
    expect(await ready()).toEqual({ stage3: true, compiling: 0, pending: ['fieldUpdate'] });
    let fail!: (e: Error) => void;
    s.compile.mockImplementationOnce(() => new Promise((_r, reject) => (fail = reject)));
    const applied = s.client.request('function.apply', {
      id: 'free-particles.acceleration',
      text: 'x',
    });
    await tick();
    expect((await ready()).compiling).toBe(1);
    fail(new Error('compiler gone'));
    expect((await applied).status).toBe('host-error');
    expect((await ready()).compiling).toBe(0);
  });

  it('RX1: export.ready names the start restore while it runs', async () => {
    let loaded!: (v: null) => void;
    const lastGood = {
      load: () => new Promise<null>((r) => (loaded = r)),
      save: async () => {},
    } as unknown as PreloadApi['lastGood'];
    const s = setup({ lastGood });
    const ready = () => s.client.request('export.ready', {});
    expect((await ready()).pending).toEqual(['the saved sources']);
    loaded(null);
    await tick();
    expect((await ready()).pending).toEqual([]);
  });

  it('the output-side MIDI slots fill the mirror the Engine reads', async () => {
    const s = setup();
    const slots = Array.from({ length: 16 }, (_, i) => i / 15);
    s.feedMidi(slots);
    await tick();
    expect(Array.from(s.e.midi()!)).toEqual(Array.from(new Float32Array(slots)));
  });

  it('hud.tick carries engine stats (+ host stats) and null stage 3 while closed', async () => {
    const s = setup();
    s.hud();
    await tick();
    const t = s.events.find((e) => e.type === 'hud.tick') as Extract<
      EngineEvent,
      { type: 'hud.tick' }
    >;
    expect(t.engine).toMatchObject({ fps: 120, frames: 7, particleCount: 1000 });
    expect(t.engine.host).toMatchObject({ divisor: 1 });
    expect(t.stage3).toBeNull();
  });

  it('V02: panic.set requests an absolute mode (the same request twice stays put; unknown modes are ignored)', async () => {
    const s = setup();
    s.client.send({ type: 'panic.set', mode: 'blackout' });
    s.client.send({ type: 'panic.set', mode: 'blackout' });
    await tick();
    expect(s.host.panic.mode()).toBe('blackout');
    s.client.send({ type: 'panic.set', mode: 'nope' as never });
    await tick();
    expect(s.host.panic.mode()).toBe('blackout');
    s.client.send({ type: 'panic.set', mode: 'off' });
    s.client.send({ type: 'panic.set', mode: 'off' });
    await tick();
    expect(s.host.panic.mode()).toBe('off');
  });

  it('panic.toggle / param.set panic.mode drive the host panic action (toggling the active mode restores)', async () => {
    const s = setup();
    s.client.send({ type: 'panic.toggle', mode: 'bypass' });
    await tick();
    expect(s.host.panic.mode()).toBe('bypass');
    s.client.send({ type: 'panic.toggle', mode: 'blackout' });
    await tick();
    expect(s.host.panic.mode()).toBe('blackout');
    s.client.send({ type: 'panic.toggle', mode: 'blackout' });
    await tick();
    expect(s.host.panic.mode()).toBe('off');
    s.client.send({ type: 'param.set', id: 'panic.mode', value: 'bypass' });
    await tick();
    expect(s.host.panic.mode()).toBe('bypass');
    s.client.send({ type: 'param.set', id: 'panic.mode', value: 'off' });
    await tick();
    expect(s.host.panic.mode()).toBe('off');
    s.hud();
    await tick();
    const t = s.events.find((e) => e.type === 'hud.tick') as Extract<
      EngineEvent,
      { type: 'hud.tick' }
    >;
    expect(t.engine.host).toMatchObject({ panic: 'off', recovery: { state: 'ok' } });
  });

  it('F5-3b: an iPhone remote press runs the trigger poll MIDI uses (particles.reset)', async () => {
    let onRemote: ((m: RemoteOpenMessage | RemoteInputMessage) => void) | null = null;
    const sent: unknown[] = [];
    const layout: RemoteLayoutState = {
      layout: {
        pages: [{ name: 'A', controls: [{ type: 'button', param: 'particles.reset' }] }],
        presets: [],
      },
      source: 'file',
      problems: [],
      rev: 1,
    };
    const s = setup({
      remote: {
        hub: {
          onRemote: (cb) => {
            onRemote = cb;
            return () => (onRemote = null);
          },
          send: (m) => sent.push(m) > 0,
        },
        layout: { get: () => Promise.resolve(layout), onChange: () => () => {} },
        timeline: () => {},
      },
    });
    expect(s.service.remote()).toMatchObject({ open: false });
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    onRemote!({ kind: 'remoteOpen', open: true });
    await tick();
    const rev = s.service.remote()!.rev;
    expect(sent).toHaveLength(1); // the surface
    onRemote!({ kind: 'remoteInput', rev, seq: 1, t: 0, writes: [], press: ['particles.reset'] });
    expect(s.e.raw.resetParticles).toHaveBeenCalledTimes(1);
    expect(info.mock.calls.some(([m]) => String(m).includes('particles.reset (remote)'))).toBe(
      true,
    );
    info.mockRestore();
    s.service.dispose();
    expect(onRemote).toBeNull();
  });

  it('F5-7: remote.state on open / close (chip); remote.watch adds a 2 Hz refresh only while open', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      let onRemote: ((m: RemoteOpenMessage | RemoteInputMessage) => void) | null = null;
      const layout: RemoteLayoutState = {
        layout: { pages: [{ name: 'A', controls: [] }], presets: [] },
        source: 'file',
        problems: [],
        rev: 1,
      };
      const s = setup({
        remote: {
          hub: {
            onRemote: (cb) => {
              onRemote = cb;
              return () => (onRemote = null);
            },
            send: () => true,
          },
          layout: { get: () => Promise.resolve(layout), onChange: () => () => {} },
          timeline: () => {},
        },
      });
      const got: boolean[] = [];
      s.client.on('remote.state', (e) => got.push(e.open));
      await tick();
      got.length = 0; // the connect snapshot
      s.client.send({ type: 'remote.watch', on: true });
      await tick();
      expect(got).toEqual([false]); // closed: one state for the panel, no timer
      vi.advanceTimersByTime(2000);
      expect(got).toEqual([false]);
      onRemote!({ kind: 'remoteOpen', open: true });
      await tick();
      expect(got).toEqual([false, true]);
      vi.advanceTimersByTime(1000);
      await tick();
      expect(got.length).toBeGreaterThanOrEqual(4); // 2 Hz while watched and open
      const n = got.length;
      s.client.send({ type: 'remote.watch', on: false });
      await tick();
      vi.advanceTimersByTime(2000);
      await tick();
      expect(got.length).toBe(n);
      s.service.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('G3-1b: vfx.call runs the vfx API on the documents; a finished change reaches the editor as vfx.changed', async () => {
    const disk = new Map([['mine.vfx.json', serializeEffectFile(effectTemplate('mine'))]]);
    const docs = createVfxDocs({
      sketch: {
        list: async () => [...disk.keys()],
        load: async (_dir, file) => disk.get(file!) ?? Promise.reject(new Error('ENOENT')),
        save: async (_dir, text, file) => void disk.set(file!, text),
        replace: async (_dir, file, text, expected) => {
          const current = disk.get(file) ?? null;
          if (current !== expected) return { ok: false, current };
          disk.set(file, text);
          return { ok: true };
        },
      },
      rebuild: async () => [],
      lanesOf: () => [],
      bindings: () => [],
      log: () => {},
    });
    const s = setup({ vfx: { docs, call: (m, p) => runVfxCall(() => docs, m, p) } });
    const editor = connectEditor(s.endpoint);
    const got = await s.client.request('vfx.call', { method: 'get', params: { name: 'mine' } });
    expect(got).toMatchObject({ ok: true, result: { name: 'mine', status: 'ok', canUndo: false } });
    const bad = await s.client.request('vfx.call', {
      method: 'apply',
      params: { name: 'mine', ops: [] },
    });
    expect(bad).toMatchObject({ ok: false, error: { code: 'invalid', data: { path: ['ops'] } } });
    await s.client.request('vfx.call', {
      method: 'apply',
      params: {
        name: 'mine',
        ops: [{ op: 'set', path: ['initialize', 'life', 'params', 'max'], value: 0.5 }],
      },
    });
    await tick();
    expect(editor.last('vfx.changed')).toEqual({
      type: 'vfx.changed',
      name: 'mine',
      rev: docs.rev,
    });
    // no stage-3 view: a preview has no lane to write, restore has nothing kept
    s.client.send({ type: 'vfx.preview', name: 'mine', module: 'life', param: 'max', value: 2 });
    s.client.send({ type: 'vfx.previewEnd', name: 'mine', restore: true });
    await tick();
    s.service.dispose();
    expect(docs.listeners.size).toBe(0);
  });

  it('G3-1b: without effect documents vfx.call answers noOutput', async () => {
    const s = setup();
    expect(await s.client.request('vfx.call', { method: 'list', params: {} })).toMatchObject({
      ok: false,
      error: { code: 'noOutput' },
    });
  });

  it('G3-7: vfx.live answers over the port; no stage-3 view = no lanes', async () => {
    const s = setup();
    expect(await s.client.request('vfx.live', { name: 'pointcloud' })).toEqual({ lanes: {} });
  });

  it('R416: particles.reset re-seeds the free particles (the stage-3 view closed); the HUD carries reseeds', async () => {
    const s = setup();
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    s.client.send({ type: 'particles.reset' });
    await tick();
    expect(s.e.raw.resetParticles).toHaveBeenCalledTimes(1);
    expect(info.mock.calls.some(([m]) => String(m).includes('particles.reset (command)'))).toBe(
      true,
    );
    info.mockRestore();
    s.hud();
    await tick();
    const t = s.events.find((e) => e.type === 'hud.tick') as Extract<
      EngineEvent,
      { type: 'hud.tick' }
    >;
    expect(t.engine.reseeds).toBe(2);
  });

  it('MIDI slot 11 is the panic param (thirds: off / bypass / blackout) with the stage-3 view closed', async () => {
    const s = setup();
    const slots = (v: number) => Array.from({ length: 16 }, (_, i) => (i === 11 ? v : 0));
    s.feedMidi(slots(0.5));
    await tick();
    expect(s.host.panic.mode()).toBe('bypass');
    s.feedMidi(slots(1));
    await tick();
    expect(s.host.panic.mode()).toBe('blackout');
    s.feedMidi(slots(0));
    await tick();
    expect(s.host.panic.mode()).toBe('off');
  });

  it('last-good: a successful apply saves sources + params; a failed one saves nothing', async () => {
    const saved: LastGood[] = [];
    const lastGood = {
      load: vi.fn(async () => null),
      save: vi.fn(async (d: LastGood) => void saved.push(d)),
    };
    const bad = setup({ lastGood });
    await bad.client.request('function.apply', { id: 'free-particles.acceleration', text: 'x' });
    expect(saved).toEqual([]);
    const s = setup({ ok: true, lastGood });
    const r = await s.client.request('function.apply', {
      id: 'free-particles.acceleration',
      text: 'vec3 acceleration(vec3 p, vec3 v, float t) { return vec3(1.0); }',
    });
    expect(r.status).toBe('applied');
    expect(saved).toHaveLength(1);
    expect(saved[0]!.sources).toEqual({
      'free-particles.acceleration':
        'vec3 acceleration(vec3 p, vec3 v, float t) { return vec3(1.0); }',
    });
    // P402: live values are not saved, only the settings (render resolution, dynamic resolution)
    expect(Object.keys(saved[0]!.params)).toEqual([
      'render.resolution',
      'render.dynamicResolution',
    ]);
  });

  it('last-good: at start the saved live params are NOT restored (P402) and the sources go through the apply path', async () => {
    const lastGood = {
      load: vi.fn(async (): Promise<LastGood> => ({
        version: 1,
        sources: { 'free-particles.acceleration': '// restored' },
        params: { 'bloom.enabled': false, 'tonemap.mode': 'neutral', 'gone.param': 3 },
      })),
      save: vi.fn(async () => {}),
    };
    const s = setup({ ok: true, lastGood });
    s.e.emitStatus({ state: 'running' }); // engine ready
    s.e.raw.getStatus = () => ({ state: 'running' }) as EngineStatus;
    await s.service.restored;
    expect(s.host.post.values()).toMatchObject({ 'bloom.enabled': true, 'tonemap.mode': 'aces' });
    expect(s.compile).toHaveBeenCalledTimes(1);
    expect(s.compile.mock.calls[0]![0].code).toBe(accelerationModuleSource('// restored'));
    expect(s.e.raw.applyCompute).toHaveBeenCalledTimes(1);
  });

  it('T411: a window that connects gets a snapshot, incl. the live (restored) sources', async () => {
    const lastGood = {
      load: vi.fn(async (): Promise<LastGood> => ({
        version: 1,
        sources: { 'free-particles.acceleration': '// restored' },
        params: {},
      })),
      save: vi.fn(async () => {}),
    };
    const s = setup({ ok: true, lastGood });
    s.e.raw.getStatus = () => ({ state: 'running' }) as EngineStatus;
    s.e.emitStatus({ state: 'running' });
    await s.service.restored;
    // a second window (the editor, after a reload) connects
    const editor = connectEditor(s.endpoint);
    await tick();
    expect(editor.types()).toEqual(
      expect.arrayContaining([
        'engine.status',
        'stage3.open',
        'monitor.state',
        'apply.metrics',
        'sources.current',
        'captureDebug.open',
      ]),
    );
    expect(editor.last('sources.current')).toEqual({
      type: 'sources.current',
      sources: { 'free-particles.acceleration': '// restored' },
    });
    // an apply from the editor becomes part of the next snapshot
    await editor.client.request('function.apply', {
      id: 'free-particles.acceleration',
      text: '// edited',
    });
    const again = connectEditor(s.endpoint);
    await tick();
    expect(again.last('sources.current')).toMatchObject({
      sources: { 'free-particles.acceleration': '// edited' },
    });
  });

  it('T411: the output-side MIDI input drives the mirror and is mirrored to the editor', async () => {
    const slots = new Float32Array(16);
    const slotCbs = new Set<(s: Float32Array) => void>();
    const stateCbs = new Set<() => void>();
    let learning: number | null = null;
    const midi = {
      slots,
      onMidiSlots: (cb: (s: Float32Array) => void) => {
        slotCbs.add(cb);
        return () => void slotCbs.delete(cb);
      },
      onSlotsReset: () => () => {},
      getState: () => ({
        status: 'ready' as const,
        devices: [{ id: 'k', name: 'knobs' }],
        mapping: [{ channel: 0, cc: 7 }],
        learning,
      }),
      subscribe: (cb: () => void) => {
        stateCbs.add(cb);
        return () => void stateCbs.delete(cb);
      },
      startLearn: vi.fn((i: number) => {
        learning = i;
        for (const cb of stateCbs) cb();
      }),
      cancelLearn: vi.fn(),
      resetMapping: vi.fn(),
      receive: vi.fn(),
    };
    const s = setup({ midi: midi as unknown as MidiSource });
    const editor = connectEditor(s.endpoint);
    slots[3] = 0.5;
    for (const cb of slotCbs) cb(slots);
    expect(s.e.midi()![3]).toBe(0.5); // the Engine's midi[16] at once
    await new Promise((r) => setTimeout(r, 60)); // slot meters are coalesced
    expect(editor.last('midi.state')).toMatchObject({
      status: 'ready',
      devices: [{ id: 'k', name: 'knobs' }],
      learning: null,
    });
    expect((editor.last('midi.state') as { slots: number[] }).slots[3]).toBe(0.5);
    editor.client.send({ type: 'midi.learn', slot: 2 });
    editor.client.send({ type: 'midi.learn', slot: null });
    editor.client.send({ type: 'midi.resetMapping' });
    await tick();
    expect(midi.startLearn).toHaveBeenCalledWith(2);
    expect(midi.cancelLearn).toHaveBeenCalledTimes(1);
    expect(midi.resetMapping).toHaveBeenCalledTimes(1);
    // SC03: the editor's debug keymap device -> the output's MIDI input, as a raw message
    editor.client.send({ type: 'midi.virtual', data: [0xb0, 16, 127] });
    await tick();
    expect(midi.receive).toHaveBeenCalledWith([0xb0, 16, 127]);
    expect(editor.last('midi.state')).toMatchObject({ learning: 2 });
  });

  it('CF1: the MIDI module off (and on again) moves no param, with the stage-3 view open too', async () => {
    const midi = createMidiInput({
      requestAccess: () => Promise.reject(new Error('no device')),
      storage: null,
    });
    // slots 0 and 1: params of the view; 2 and 3: the service's own (panic, a trigger)
    const targets = ['bloom.intensity', 'bloom.knee', 'panic.mode', 'particles.reset'];
    const all = Array.from({ length: 16 }, (_, i) => targets[i] ?? null);
    const s = setup({
      midi,
      midiTargets: {
        get: () => ({ targets: all, custom: all.map(() => true) }),
        subscribe: () => () => {},
      },
    });
    attachOutputSurfaces(s.surfaces, 'stage3', { width: 16, height: 9 } as HTMLCanvasElement);
    s.client.send({ type: 'stage3.setOpen', open: true });
    await tick();
    expect(s.service.stage3()).not.toBeNull();
    const at = (id: string) => {
      const r = resolveParam(s.host.post.registry, id)!;
      return r.set.vals[r.param];
    };
    const knob = (slot: number, value: number) => midi.receive([0xb0, 16 + slot, value]);
    const start = at('bloom.knee');
    knob(0, 100);
    knob(2, 64); // the middle third
    knob(3, 127);
    const intensity = at('bloom.intensity');
    expect(intensity).toBeGreaterThan(0);
    expect(s.host.panic.mode()).toBe('bypass');
    const now = () => [at('bloom.intensity'), at('bloom.knee'), s.host.panic.mode()];
    const kept = [intensity, start, 'bypass'];

    midi.setEnabled(false);
    expect(s.e.midi()![0]).toBe(0); // decision 0042: the slots are at 0
    expect(now()).toEqual(kept);
    midi.setEnabled(true);
    await tick();
    expect(now()).toEqual(kept);
    knob(1, 127); // another knob moves its own param only
    expect(at('bloom.knee')).not.toBe(start);
    expect(at('bloom.intensity')).toBe(intensity);
    expect(s.host.panic.mode()).toBe('bypass');
    knob(0, 10); // its own knob drives it again
    expect(at('bloom.intensity')).toBeLessThan(intensity as number);
  });

  it('RC01 (C-AZ-3 / C4): a malformed midi.virtual payload is dropped without a throw, counted at debug level', async () => {
    const m = fakeMidiSource();
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    try {
      const s = setup({ midi: m.source });
      const editor = connectEditor(s.endpoint);
      const send = (data: unknown) => editor.client.send({ type: 'midi.virtual', data } as never);
      send(undefined);
      send('0x90');
      send([0x90, 'x', 1]);
      send([0x90, NaN, 1]);
      send(new Array(1000).fill(1));
      await tick();
      expect(
        (m.source as unknown as { receive: ReturnType<typeof vi.fn> }).receive,
      ).not.toHaveBeenCalled();
      expect(debug.mock.calls.some((c) => /dropped \(malformed\)/.test(String(c[0])))).toBe(true);
      send([0x90, 60, 100]);
      await tick();
      expect(
        (m.source as unknown as { receive: ReturnType<typeof vi.fn> }).receive,
      ).toHaveBeenCalledWith([0x90, 60, 100]);
    } finally {
      debug.mockRestore();
    }
  });

  it('RC01 (C5): dispose clears the process-wide warn sink', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const s = setup();
      const editor = connectEditor(s.endpoint);
      scriptWarn('first');
      await tick();
      expect(editor.last('script.warn')).toMatchObject({ message: 'first' });
      s.service.dispose();
      scriptWarn('second');
      await tick();
      expect(editor.last('script.warn')).toMatchObject({ message: 'first' });
    } finally {
      warn.mockRestore();
      resetScriptWarn();
    }
  });

  it('T411: captureDebug.toggle flips the debug view state for every window', async () => {
    const s = setup();
    const editor = connectEditor(s.endpoint);
    await tick();
    expect(editor.last('captureDebug.open')).toMatchObject({ open: false });
    editor.client.send({ type: 'captureDebug.toggle' });
    await tick();
    expect(editor.last('captureDebug.open')).toMatchObject({ open: true });
  });

  it('F3-2: graph.describe is routed to the host; nobody asking = never built, HUD unchanged', async () => {
    const s = setup();
    const describe = vi.mocked(describeGraphRenderHost);
    describe.mockClear();
    for (let i = 0; i < 4; i++) s.hud();
    await tick();
    expect(describe).not.toHaveBeenCalled();
    const hud = s.events.filter((e) => e.type === 'hud.tick');
    expect(hud.length).toBeGreaterThan(0);
    for (const t of hud)
      expect(JSON.stringify(t)).not.toMatch(/describe|ranLastFrame|lastViewByName/);
    // no device in this setup: null, but answered (and built once)
    expect(await s.client.request('graph.describe', {})).toBeNull();
    expect(describe).toHaveBeenCalledTimes(1);
    expect(describe.mock.calls[0]![0]).toBe(s.host);
    expect(describe.mock.calls[0]![1]!.functionsOf!('field')).toEqual(['field.fieldUpdate']);
  });

  it('F3-7: closed panel over 60 hud ticks: describe never built, hud.tick has one fixed shape', async () => {
    const s = setup();
    const describe = vi.mocked(describeGraphRenderHost);
    describe.mockClear();
    for (let i = 0; i < 60; i++) s.hud();
    await tick();
    expect(describe).not.toHaveBeenCalled();
    const hud = s.events.filter((e) => e.type === 'hud.tick');
    expect(hud.length).toBeGreaterThanOrEqual(60);
    // nothing in the payload grows with the graph: the same keys on every tick, no graph JSON in it
    const keys = (e: unknown) =>
      Object.keys(e as object)
        .sort()
        .join();
    for (const t of hud) expect(keys(t)).toBe(keys(hud[0]));
    expect(JSON.stringify(hud[0])).not.toMatch(/describe|ranLastFrame|lastViewByName|"issues"/);
  });

  it('compiler.restart is answered after the compiler restarted', async () => {
    const s = setup();
    expect(await s.client.request('compiler.restart', {})).toEqual({ ok: true });
  });

  it('T421: monitor windows open / close by message or by themselves; the canvas is an output surface', async () => {
    // the monitors are views of the stage-3 runtime: only with the stage-3 view open (R401)
    const s = setup({ stage3Open: true });
    const state = () =>
      s.events.filter((e) => e.type === 'monitor.state').at(-1) as Extract<
        EngineEvent,
        { type: 'monitor.state' }
      >;
    s.client.send({ type: 'monitor.setOpen', monitor: 'game', open: true });
    s.client.send({ type: 'monitor.setOpen', monitor: 'game', open: true }); // already open
    await tick();
    expect(s.monitors.map((m) => m.m.name)).toEqual(['game']);
    expect(state().open).toEqual({ game: true });
    expect(state().scene).toEqual({
      post: true,
      scale: 0.5,
      divisor: 2,
      gizmos: true,
      viewMode: 'lit',
      flags: { bloom: true, shadows: true, lighting: true, sdf: true, particles: true },
    });
    expect(canvasOutputSurfaces(s.surfaces, 'gameMonitor')).toBe(s.monitors[0]!.m.canvas);
    // the window's own close button
    s.monitors[0]!.onClosed();
    await tick();
    expect(state().open).toEqual({ game: false });
    expect(canvasOutputSurfaces(s.surfaces, 'gameMonitor')).toBeNull();
    s.client.send({ type: 'monitor.setOpen', monitor: 'game', open: true });
    await tick();
    s.client.send({ type: 'monitor.setOpen', monitor: 'game', open: false });
    s.client.send({ type: 'scene.settings', settings: { post: false, scale: 0.25, divisor: 0 } });
    await tick();
    expect(s.monitors[1]!.close).toHaveBeenCalled();
    expect(state().open).toEqual({ game: false });
    // divisor 0 is invalid: kept at 2
    expect(state().scene).toEqual({
      post: false,
      scale: 0.25,
      divisor: 2,
      gizmos: true,
      viewMode: 'lit',
      flags: { bloom: true, shadows: true, lighting: true, sdf: true, particles: true },
    });
  });

  it('SM01: an old editor asking for the removed scene monitor is ignored (no window, no error)', async () => {
    const s = setup({ stage3Open: true });
    s.client.send({ type: 'monitor.setOpen', monitor: 'scene' as never, open: true });
    await tick();
    expect(s.monitors).toHaveLength(0);
    const last = s.events.filter((e) => e.type === 'monitor.state').at(-1) as Extract<
      EngineEvent,
      { type: 'monitor.state' }
    >;
    expect(last.open).toEqual({ game: false });
  });

  it('R401: monitors cannot be opened while the stage-3 view is closed and close with it', async () => {
    const s = setup();
    const state = () =>
      s.events.filter((e) => e.type === 'monitor.state').at(-1) as Extract<
        EngineEvent,
        { type: 'monitor.state' }
      >;
    await tick();
    const before = s.events.filter((e) => e.type === 'monitor.state').length;
    s.client.send({ type: 'monitor.setOpen', monitor: 'game', open: true });
    await tick();
    expect(s.monitors).toHaveLength(0);
    // the refusal is reported (the editor's button goes back to closed)
    expect(s.events.filter((e) => e.type === 'monitor.state').length).toBe(before + 1);
    expect(state().open).toEqual({ game: false });
    s.client.send({ type: 'stage3.setOpen', open: true });
    s.client.send({ type: 'monitor.setOpen', monitor: 'game', open: true });
    await tick();
    expect(state().open).toEqual({ game: true });
    s.client.send({ type: 'stage3.setOpen', open: false });
    await tick();
    expect(s.monitors.every((m) => m.close.mock.calls.length === 1)).toBe(true);
    expect(state().open).toEqual({ game: false });
    expect(canvasOutputSurfaces(s.surfaces, 'gameMonitor')).toBeNull();
  });
});

describe('engine service device acquisition (F6-4)', () => {
  const fakeGpu = () => {
    const requestAdapter = vi.fn(async () => null);
    return { gpu: { requestAdapter } as unknown as GPU, requestAdapter };
  };

  it('acquireDevice: the service asks the render host for the device at start', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const f = fakeGpu();
    setup({ gpu: f.gpu, acquireDevice: true });
    await vi.waitFor(() => expect(f.requestAdapter).toHaveBeenCalledTimes(1));
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('[engine] no GPU device')),
    );
    warn.mockRestore();
  });

  it('default: the device is left to the stage-1 canvas (no request at start)', async () => {
    const f = fakeGpu();
    setup({ gpu: f.gpu });
    await Promise.resolve();
    expect(f.requestAdapter).not.toHaveBeenCalled();
  });
});

describe('engine service last-good restore (R401)', () => {
  const ACCEL = 'free-particles.acceleration';
  /** A last-good API whose load resolves when the test says so; saves are recorded. */
  function deferredLastGood(doc: LastGood | null) {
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
  const ready = (s: ReturnType<typeof setup>) => {
    s.e.raw.getStatus = () => ({ state: 'running' }) as EngineStatus;
    s.e.emitStatus({ state: 'running' });
  };

  it('a user apply made while the restore waits stays live and in last-good', async () => {
    const lg = deferredLastGood({
      version: 1,
      sources: { [ACCEL]: '// saved' },
      params: { 'bloom.enabled': false, 'tonemap.mode': 'neutral' },
    });
    const s = setup({ ok: true, lastGood: lg.api });
    // the editor is faster than the file read: its param and its apply are newer
    s.client.send({ type: 'param.set', id: 'tonemap.mode', value: 'none' });
    await tick();
    lg.release();
    await tick();
    await s.client.request('function.apply', { id: ACCEL, text: '// user' });
    ready(s);
    await s.service.restored;
    expect(s.compile.mock.calls.map((c) => c[0].code)).toEqual([
      accelerationModuleSource('// user'),
    ]);
    expect(s.host.post.values()['tonemap.mode']).toBe('none');
    expect(s.host.post.values()['bloom.enabled']).toBe(true); // saved live value: not restored (P402)
    expect(lg.saved.at(-1)!.sources).toEqual({ [ACCEL]: '// user' });
  });

  it('a failed restore apply drops its own text from last-good', async () => {
    const lg = deferredLastGood({ version: 1, sources: { [ACCEL]: '// saved' }, params: {} });
    const s = setup({ ok: false, lastGood: lg.api }); // every compile fails (host error)
    lg.release();
    ready(s);
    await s.service.restored;
    await s.client.request('function.apply', { id: ACCEL, text: '// fails too' });
    s.client.send({ type: 'param.set', id: 'bloom.enabled', value: false });
    await tick();
    s.hud(); // a param save
    expect(lg.saved.at(-1)!.sources).toEqual({});
  });

  it('saves and restores the render resolution; the grade LUT path is live and not saved (P402)', async () => {
    const cube = ['LUT_3D_SIZE 2', ...Array.from({ length: 8 }, () => '0 0 0')].join('\n');
    const sketch = {
      load: vi.fn(async () => cube),
      save: vi.fn(async () => {}),
      onExternalChange: () => () => {},
      watchFolder: () => () => {},
    } as unknown as PreloadApi['sketch'];
    const saved: LastGood[] = [];
    const lastGood = {
      load: vi.fn(async () => null),
      save: vi.fn(async (d: LastGood) => void saved.push(d)),
    };
    const s = setup({ ok: true, lastGood, sketch });
    s.client.send({ type: 'grade.lut', path: 'looks/teal.cube' });
    s.client.send({ type: 'render.resolution', preset: '4k' });
    // T419c: dynamic resolution is a setting saved next to the preset
    s.client.send({ type: 'param.set', id: 'render.dynamicResolution', value: true });
    await tick();
    await tick();
    await s.client.request('function.apply', { id: ACCEL, text: '// x' });
    expect(saved.at(-1)!.params).toEqual({
      'render.resolution': '4k',
      'render.dynamicResolution': true,
    });
    // a new start with that document sets the preset; the LUT is live and stays unloaded
    const s2 = setup({
      ok: true,
      sketch,
      lastGood: { load: vi.fn(async () => saved.at(-1)!), save: vi.fn(async () => {}) },
    });
    ready(s2);
    await s2.service.restored;
    expect(statsRenderHost(s2.host).render.preset).toBe('4k');
    expect(statsRenderHost(s2.host).render.dynRes.enabled).toBe(true);
    s2.hud();
    await tick();
    const hud = s2.events.filter((e) => e.type === 'hud.tick').at(-1) as Extract<
      EngineEvent,
      { type: 'hud.tick' }
    >;
    expect(hud.engine.post['grade.lut.path']).toBe(''); // live: not restored (P402)
  });

  it('crash-loop breaker: the marker is on disk before the saved code runs and goes after good frames', async () => {
    const lg = deferredLastGood({ version: 1, sources: { [ACCEL]: '// saved' }, params: {} });
    const s = setup({ ok: true, lastGood: lg.api });
    let savedBeforeCompile: LastGood | undefined;
    s.compile.mockImplementationOnce(async (req: CompileRequest) => {
      savedBeforeCompile = lg.saved.at(-1);
      return {
        sketchPath: req.sketchPath,
        fragmentId: req.fragmentId,
        revision: req.revision,
        result: { wgsl: '/* wgsl */', diagnostics: [], map: [] } as never,
        vfxModule: FREE_MODULE,
        hostError: null,
        timing: { convertMs: 1, utilityRoundTripMs: 2, ipcRoundTripMs: 3 },
        wasmLoads: 1,
      };
    });
    lg.release();
    ready(s);
    await s.service.restored;
    expect(savedBeforeCompile?.restoring).toBe(true);
    s.hud();
    expect(lg.saved.at(-1)!.restoring).toBe(true); // no good frames yet
    (s.host.skipper as { rendered: number }).rendered += 200;
    s.hud();
    expect(lg.saved.at(-1)!.restoring).toBeUndefined();
    expect(lg.saved.at(-1)!.sources).toEqual({ [ACCEL]: '// saved' });
  });

  it('R414: the start-restore marker goes RESTORE_STABLE_FRAMES (10) host frames after the restore, checked every frame', async () => {
    // a clean quit ~2 s after a start used to leave the marker set (120 frames on the HUD
    // tick), so the next start skipped every saved source
    const lg = deferredLastGood({ version: 1, sources: { [ACCEL]: '// saved' }, params: {} });
    const s = setup({ ok: true, lastGood: lg.api });
    lg.release();
    ready(s);
    await s.service.restored;
    const frame = () => s.host.clients.find((c) => c.order === -100)!.frame({} as never);
    frame();
    await tick();
    expect(lg.saved.at(-1)!.restoring).toBe(true); // no good frames yet
    expect(RESTORE_STABLE_FRAMES).toBe(10);
    (s.host.skipper as { rendered: number }).rendered += RESTORE_STABLE_FRAMES;
    frame(); // no HUD tick needed
    await tick();
    expect(lg.saved.at(-1)!.restoring).toBeUndefined();
    expect(lg.saved.at(-1)!.sources).toEqual({ [ACCEL]: '// saved' });
  });

  it('crash-loop breaker: a start that finds the marker starts without the saved sources and says so', async () => {
    const lg = deferredLastGood({
      version: 1,
      sources: { [ACCEL]: '// crashes the GPU' },
      params: { 'bloom.enabled': false },
      restoring: true,
    });
    const s = setup({ ok: true, lastGood: lg.api });
    lg.release();
    ready(s);
    await s.service.restored;
    expect(s.compile).not.toHaveBeenCalled();
    expect(s.host.post.values()['bloom.enabled']).toBe(true); // live params never come back (P402)
    expect(lg.saved.at(-1)!.restoring).toBeUndefined();
    expect(lg.saved.at(-1)!.sources).toEqual({});
    s.hud();
    await tick();
    const hud = s.events.filter((e) => e.type === 'hud.tick').at(-1) as Extract<
      EngineEvent,
      { type: 'hud.tick' }
    >;
    expect(hud.engine.lastGood).toEqual({ state: 'skipped', skipped: [ACCEL] });
  });

  // R411: SDF map auto-load vs the start restore (review 4b completeness F3, concurrency F4)
  const SDF_ID = 'sdf.sphere';
  const sdfScene = {
    name: 'main',
    scene: {
      version: 8 as const,
      entities: [
        testEntity({
          id: 's1',
          name: 'SDF',
          parent: null,
          transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
          role: 'sdf',
          data: { map: 'sphere.glsl', size: [1, 1, 1], color: [1, 1, 1] },
          components: [],
        }),
      ],
    } as never,
  };
  const sdfSketch = () => {
    const loads: string[] = [];
    const api = {
      load: vi.fn(async (name: string, file?: string) => {
        loads.push(`${name}/${file}`);
        return 'float map(vec3 p) { return length(p) - 0.5; }';
      }),
      save: vi.fn(async () => {}),
      onExternalChange: () => () => {},
      watchFolder: () => () => {},
    } as unknown as PreloadApi['sketch'];
    return { api, loads };
  };
  /** Run the service's host client (the SDF map scan) as a host frame would. */
  const frame = (s: ReturnType<typeof setup>) =>
    s.host.clients.find((c) => c.order === -100)!.frame({} as never);

  it('crash-loop breaker: an SDF map source it skipped is not auto-loaded from its file either', async () => {
    const lg = deferredLastGood({
      version: 1,
      sources: { [SDF_ID]: 'float map(vec3 p) { /* hangs the GPU */ return 1.0; }' },
      params: {},
      restoring: true,
      scene: sdfScene,
    });
    const sk = sdfSketch();
    const s = setup({ ok: true, lastGood: lg.api, sketch: sk.api });
    lg.release();
    ready(s);
    await s.service.restored;
    frame(s);
    for (let i = 0; i < 5; i++) await tick();
    expect(sk.loads).toEqual([]);
    expect(s.compile).not.toHaveBeenCalled();
    // the user applies it again: that apply runs
    await s.client.request('function.apply', {
      id: SDF_ID,
      text: 'float map(vec3 p) { return 1.0; }',
    });
    expect(s.compile).toHaveBeenCalledTimes(1);
  });

  it('R413 (R411 residual): an SDF auto-load runs under the crash-loop marker, its text in the file', async () => {
    const lg = deferredLastGood({ version: 1, sources: {}, params: {}, scene: sdfScene });
    const sk = sdfSketch();
    const s = setup({ ok: true, lastGood: lg.api, sketch: sk.api });
    let savedAtCompile: LastGood | undefined;
    s.compile.mockImplementationOnce(async (req: CompileRequest) => {
      savedAtCompile = lg.saved.at(-1);
      return {
        sketchPath: req.sketchPath,
        fragmentId: req.fragmentId,
        revision: req.revision,
        result: { wgsl: '/* wgsl */', diagnostics: [], map: [] } as never,
        vfxModule: FREE_MODULE,
        hostError: null,
        timing: { convertMs: 1, utilityRoundTripMs: 2, ipcRoundTripMs: 3 },
        wasmLoads: 1,
      };
    });
    lg.release();
    ready(s);
    await s.service.restored;
    frame(s);
    await vi.waitFor(() => expect(s.compile).toHaveBeenCalled());
    // a crash or GPU hang from here on: the next start finds the marker and this source, and
    // skips both (the breaker test above: a skipped SDF source is not auto-loaded either)
    expect(savedAtCompile?.restoring).toBe(true);
    expect(Object.keys(savedAtCompile?.sources ?? {})).toEqual([SDF_ID]);
    for (let i = 0; i < 10; i++) await tick();
    frame(s);
    expect(lg.saved.at(-1)!.restoring).toBe(true); // no good frames yet
    (s.host.skipper as { rendered: number }).rendered += AUTO_LOAD_STABLE_FRAMES;
    frame(s); // checked every host frame (a short window: a clean quit inside it costs a start)
    expect(lg.saved.at(-1)!.restoring).toBeUndefined();
  });

  it('PB07: function.rename frees the old slot once the scene stopped using the file; the new file loads', async () => {
    const lg = deferredLastGood({ version: 1, sources: {}, params: {}, scene: sdfScene });
    const sk = sdfSketch();
    const s = setup({ ok: true, lastGood: lg.api, sketch: sk.api });
    lg.release();
    ready(s);
    await s.service.restored;
    frame(s);
    await vi.waitFor(() => expect(sk.loads).toEqual(['sdf/sphere.glsl']));
    // the scene still uses the file: nothing moves (the editor rewrites the references first)
    expect(
      await s.client.request('function.rename', { from: 'sdf.sphere', to: 'sdf.ball' }),
    ).toEqual({
      moved: false,
    });
    expect(s.service.sdfMaps()?.files.map((f) => f.file)).toEqual(['sphere.glsl']);
    const renamed = structuredClone(sdfScene.scene) as unknown as Scene;
    roleDataOf(renamed.entities[0]!)['map'] = 'ball.glsl';
    s.client.send({
      type: 'sceneDoc.snapshot',
      name: 'main',
      seq: 0,
      scene: renamed as never,
      runtime: { version: 8, entities: [] } as never,
    });
    await tick();
    await s.client.request('function.rename', { from: 'sdf.sphere', to: 'sdf.ball' });
    frame(s);
    await vi.waitFor(() => expect(sk.loads).toEqual(['sdf/sphere.glsl', 'sdf/ball.glsl']));
    // the old slot is gone (MAX_SDF_MAP_FILES), the old file is never read again
    expect(s.service.sdfMaps()?.files.map((f) => f.file)).toEqual(['ball.glsl']);
    for (let i = 0; i < 5; i++) await tick();
    expect(sk.loads).toEqual(['sdf/sphere.glsl', 'sdf/ball.glsl']);
  });

  describe('G5R: file-backed functions on a GPU (fake device): post, material, SDF map', () => {
    /** Every other method gives an empty object. */
    const device = () =>
      new Proxy(
        {
          popErrorScope: async () => null,
          createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
          createTexture: () => ({ createView: () => ({}) }),
          createRenderPipelineAsync: async () => ({}),
          queue: { writeTexture: () => {}, writeBuffer: () => {} },
        } as Record<string, unknown>,
        { get: (own, key) => (key === 'then' ? undefined : (own[key as string] ?? (() => ({})))) },
      ) as unknown as GPUDevice;
    const entity = (id: string, role: 'mesh' | 'sdf', data: Record<string, unknown>) =>
      testEntity({
        id,
        name: id,
        parent: null,
        transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
        role,
        ...(role === 'mesh' ? { sub: 'cube' } : {}),
        data,
        components: [],
      } as never);
    const scene = {
      name: 'main',
      scene: {
        version: 8 as const,
        entities: [
          entity('m1', 'mesh', { material: 'a' }),
          entity('s1', 'sdf', { map: 's.glsl', size: [1, 1, 1], color: [1, 1, 1] }),
        ],
      } as never,
    };
    const FOLDERS = { post: 'post', materials: 'material', sdf: 'sdf' } as const;
    type Folder = keyof typeof FOLDERS;
    const folders = Object.keys(FOLDERS) as Folder[];

    async function start(
      sources: Record<string, string>,
      functionFiles: Record<string, string> = {},
    ) {
      for (const [k, v] of Object.entries({
        GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 },
        GPUBufferUsage: { VERTEX: 32, COPY_DST: 8, UNIFORM: 64, STORAGE: 128 },
        GPUTextureUsage: { COPY_DST: 2, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 },
      }))
        vi.stubGlobal(k, v);
      const disk: Record<string, Record<string, string>> = {
        post: {
          'a.post.json': JSON.stringify({
            version: 1,
            id: 'a',
            shader: 's.glsl',
            point: 'final',
          }),
          's.glsl': 'one',
        },
        materials: {
          'a.material.json': JSON.stringify({ version: 1, id: 'a', shader: 's.glsl' }),
          's.glsl': 'one',
        },
        sdf: { 's.glsl': 'one' },
      };
      const watching = new Map<string, FolderWatchHandlers>();
      const sketch = {
        list: async (n: string) => Object.keys(disk[n] ?? {}).sort(),
        load: async (n: string, file: string) => {
          const t = disk[n]?.[file];
          if (t === undefined) throw new Error('ENOENT');
          return t;
        },
        functionFiles: async () => functionFiles,
        save: async () => {},
        onExternalChange: () => () => {},
        watchFolder: (folder: string, on: FolderWatchHandlers) => {
          watching.set(folder, on);
          on.onFiles(Object.entries(disk[folder]!).map(([file, text]) => ({ file, text })));
          return () => {};
        },
      } as unknown as PreloadApi['sketch'];
      const lg = deferredLastGood({ version: 1, sources, params: {}, scene });
      const s = setup({ ok: true, lastGood: lg.api, sketch });
      s.compile.mockImplementation(async (req: CompileRequest) => ({
        sketchPath: req.sketchPath,
        fragmentId: req.fragmentId,
        revision: req.revision,
        result: (req.code.includes('broken')
          ? { wgsl: null, diagnostics: [{ stage: 'parse', message: 'nope', location: null }] }
          : { wgsl: '/* wgsl */', diagnostics: [], map: [] }) as never,
        vfxModule: undefined as never,
        hostError: null,
        timing: { convertMs: 0, utilityRoundTripMs: 0, ipcRoundTripMs: 0 },
        wasmLoads: 1,
      }));
      const host = s.host as unknown as {
        dev: GPUDevice | null;
        restoreHandlers: { cb: (d: GPUDevice) => void }[];
      };
      host.dev = device();
      host.restoreHandlers = host.restoreHandlers ?? [];
      lg.release();
      ready(s);
      const frames = async () => {
        for (let i = 0; i < 15; i++) {
          for (const c of s.host.clients) if (c.order !== 0) c.frame({} as never);
          await tick();
        }
      };
      await Promise.all([s.service.restored, frames()]);
      await frames();
      const change = (folder: Folder, file: string, text: string | null) => {
        const kind = text === null ? 'removed' : file in disk[folder]! ? 'changed' : 'added';
        if (text === null) delete disk[folder]![file];
        else disk[folder]![file] = text;
        watching.get(folder)?.onChange({ folder, file, kind, text } as never);
      };
      return {
        ...s,
        lg,
        host,
        frames,
        change,
        read: (folder: Folder, file: string) => disk[folder]![file]!,
        problems: async () => (await s.client.request('export.shaders', {})).problems,
        messages: (id: string) => {
          const all = s.events.filter((e) => e.type === 'function.diagnostics' && e.id === id);
          const last = all.at(-1) as { diagnostics: { message: string }[] } | undefined;
          return (last?.diagnostics ?? []).map((x) => x.message);
        },
      };
    }

    afterEach(() => vi.unstubAllGlobals());

    it.each(folders)(
      'S1: %s: a saved source whose file is gone and unused does not block the export and leaves last-good',
      async (folder) => {
        const id = `${FOLDERS[folder]}.old`;
        const s = await start({ [id]: 'one' });
        s.hud();
        expect(Object.keys(s.lg.saved.at(-1)!.sources)).toContain(id); // it was restored
        expect(await s.problems()).toEqual([]);
        await tick();
        expect(Object.keys(s.lg.saved.at(-1)!.sources).sort()).toEqual([
          'material.s',
          'post.s',
          'sdf.s',
        ]);
        s.service.dispose();
      },
    );

    it.each(folders)(
      'S2: %s: a failed compile goes with its file; one in use goes on blocking',
      async (folder) => {
        const name = FOLDERS[folder];
        const s = await start({});
        // a function nothing uses: broken, its file is not there
        await s.client.request('function.apply', { id: `${name}.old`, text: 'broken' });
        // the one in use: broken too
        await s.client.request('function.apply', { id: `${name}.s`, text: 'broken' });
        const problems = await s.problems();
        expect(problems.map((p) => 'source' in p && p.source)).toEqual([`${folder}/s.glsl`]);
        expect(s.messages(`${name}.old`)).toEqual([]);
        expect(s.messages(`${name}.s`)).toEqual(['nope']);
        s.service.dispose();
      },
    );

    it.each(['post', 'materials'] as const)(
      'C1: %s: an edit during a device loss is what runs after it; a broken file keeps its diagnostic',
      async (folder) => {
        const id = `${FOLDERS[folder]}.s`;
        const s = await start({});
        const lose = () => void (s.host.dev = null);
        const recover = () => {
          s.host.dev = device();
          for (const h of s.host.restoreHandlers) h.cb(s.host.dev);
        };
        const running = () => {
          s.hud();
          return s.lg.saved.at(-1)!.sources[id];
        };
        lose();
        s.change(folder, 's.glsl', 'two');
        await s.frames();
        recover();
        await s.frames();
        expect([running(), s.messages(id)]).toEqual(['two', []]);
        s.change(folder, 's.glsl', 'broken');
        await s.frames();
        lose();
        await s.frames();
        recover();
        await s.frames();
        expect([running(), s.messages(id)]).toEqual(['two', ['nope']]);
        const slots = folder === 'post' ? s.service.postPasses()! : s.service.materials()!;
        const built = slots.builds;
        await s.frames();
        expect(slots.builds).toBe(built);
        s.service.dispose();
      },
    );

    it.each([
      ['post.grade', 'post/my-grade.glsl', 'grade'],
      ['post.fullpass', 'sdf/my-full.glsl', 'fragmentPass'],
    ])(
      'S1: %s kept in %s: an unsaved edit and a failed compile go on blocking',
      async (id, path, fragmentId) => {
        const s = await start({}, { [id]: path });
        const [folder, file] = path.split('/') as [Folder, string];
        s.change(folder, file, 'saved');
        const user = s.host as unknown as { user: Record<string, { apply: unknown }> };
        for (const slot of Object.values(user.user))
          slot.apply = async (_wgsl: string, revision: number) => ({
            status: 'applied',
            revision,
            timings: { moduleMs: 0, pipelineMs: 0, firstFrameAt: null },
          });
        const apply = (text: string) => s.client.request('function.apply', { id, text });
        expect(await apply('edited')).toMatchObject({ status: 'applied' });
        const notApplied = expect.objectContaining({
          type: 'not-applied',
          functionId: id,
          file: path,
        });
        expect(await s.problems()).toContainEqual(notApplied);
        // its file is gone: still a problem, not a source to forget
        s.change(folder, file, null);
        expect(await s.problems()).toContainEqual(notApplied);
        await apply('broken');
        const failed = { type: 'compile-failed', kind: 'slot', id: fragmentId };
        expect(await s.problems()).toEqual(
          expect.arrayContaining([notApplied, expect.objectContaining(failed)]),
        );
        s.service.dispose();
      },
    );

    it.each([
      ['post', 'before'],
      ['post', 'after'],
      ['materials', 'before'],
      ['materials', 'after'],
    ] as const)(
      'F4R: %s: an applied, unsaved text goes on running under the new name of its file (the engine hears of the rename %s the folder)',
      async (folder, order) => {
        const name = FOLDERS[folder];
        const [from, to] = [`${name}.s`, `${name}.t`];
        const s = await start({});
        const user = s.client.request('function.apply', { id: from, text: 'draft' });
        await s.frames();
        expect(await user).toMatchObject({ status: 'applied' });
        // the document names the new file; the folder: one went, one came
        const doc = folder === 'post' ? 'a.post.json' : 'a.material.json';
        const events = async () => {
          s.change(folder, doc, s.read(folder, doc).replace('s.glsl', 't.glsl'));
          await s.frames();
          s.change(folder, 's.glsl', null);
          s.change(folder, 't.glsl', 'one');
          await s.frames();
        };
        const rename = async () => {
          const r = s.client.request('function.rename', { from, to });
          await s.frames();
          expect(await r).toEqual({ moved: true });
        };
        if (order === 'before') {
          await rename();
          await events();
        } else {
          await events();
          await rename();
        }
        const running = () => {
          s.hud();
          return s.lg.saved.at(-1)!.sources;
        };
        expect(running()).toMatchObject({ [to]: 'draft' });
        // it is still not saved: the export stops, under the new id only
        expect(await s.problems()).toEqual([
          expect.objectContaining({
            type: 'not-applied',
            functionId: to,
            file: `${folder}/t.glsl`,
          }),
        ]);
        await tick();
        expect(running()).not.toHaveProperty([from]);
        expect(s.messages(from)).toEqual([]);
        expect(s.messages(to)).toEqual([]);
        // an edit from outside goes on winning, also after the file was away
        s.change(folder, 't.glsl', 'two');
        await s.frames();
        expect(running()).toMatchObject({ [to]: 'two' });
        s.change(folder, 't.glsl', null);
        await s.frames();
        s.change(folder, 't.glsl', 'three');
        await s.frames();
        expect(running()).toMatchObject({ [to]: 'three' });
        s.service.dispose();
      },
    );

    it('F4R: a saved text is not moved: the new file is read', async () => {
      const s = await start({});
      const r = s.client.request('function.rename', { from: 'material.s', to: 'material.t' });
      expect(await r).toEqual({ moved: false });
      // another family, no family, the same name
      for (const [from, to] of [
        ['material.s', 'post.t'],
        ['vfxModule.a', 'vfxModule.b'],
        ['material.s', 'material.s'],
      ] as const)
        expect(await s.client.request('function.rename', { from, to })).toEqual({ moved: false });
      s.service.dispose();
    });

    it.each(['post.grade', 'post.fullpass'])(
      'F4R: %s keeps its id when its file is renamed: nothing moves, the edit goes on blocking',
      async (id) => {
        const files = { [id]: 'post/mine.glsl' };
        const s = await start({}, files);
        s.change('post', 'mine.glsl', 'saved');
        const user = s.host as unknown as { user: Record<string, { apply: unknown }> };
        for (const slot of Object.values(user.user))
          slot.apply = async (_wgsl: string, revision: number) => ({
            status: 'applied',
            revision,
            timings: { moduleMs: 0, pipelineMs: 0, firstFrameAt: null },
          });
        const done = await s.client.request('function.apply', { id, text: 'edited' });
        expect(done).toMatchObject({ status: 'applied' });
        s.change('post', 'mine.glsl', null);
        s.change('post', 'yours.glsl', 'saved');
        files[id] = 'post/yours.glsl';
        for (const to of [id, 'post.yours'])
          expect(await s.client.request('function.rename', { from: id, to })).toEqual({
            moved: false,
          });
        await s.frames();
        expect(await s.problems()).toEqual([
          expect.objectContaining({ type: 'not-applied', functionId: id, file: 'post/yours.glsl' }),
        ]);
        s.service.dispose();
      },
    );

    it.each(folders)('S1: %s: a source in use and not saved goes on blocking', async (folder) => {
      const id = `${FOLDERS[folder]}.s`;
      const s = await start({});
      const done = s.client.request('function.apply', { id, text: 'draft' });
      await s.frames();
      expect(await done).toMatchObject({ status: 'applied', diagnostics: [] });
      expect(await s.problems()).toEqual([
        expect.objectContaining({ type: 'not-applied', functionId: id }),
      ]);
      s.service.dispose();
    });
  });

  it('M2b: a scene mesh loads its material file, then its shader under the marker; an outside edit compiles', async () => {
    const disk: Record<string, string> = {
      'a.material.json': JSON.stringify({ version: 1, id: 'a', shader: 's.glsl' }),
      's.glsl': 'one',
    };
    let watching: FolderWatchHandlers | undefined;
    const changed = (text: string) =>
      watching!.onChange({ folder: 'materials', file: 's.glsl', kind: 'changed', text });
    const api = {
      list: async () => Object.keys(disk),
      load: async (_n: string, file: string) => disk[file],
      save: async () => {},
      watchFolder: (folder: string, on: FolderWatchHandlers) => {
        if (folder === 'materials') watching = on;
        on.onFiles([]);
        return () => {};
      },
    } as unknown as PreloadApi['sketch'];
    const mesh = testEntity({
      id: 'm1',
      name: 'Mesh',
      parent: null,
      transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
      role: 'mesh',
      sub: 'cube',
      data: { material: 'a' },
      components: [],
    });
    const scene = { name: 'main', scene: { version: 8 as const, entities: [mesh] } as never };
    const start = (doc: Partial<LastGood>) => {
      const lg = deferredLastGood({ version: 1, sources: {}, params: {}, scene, ...doc });
      const s = setup({ ok: true, lastGood: lg.api, sketch: api });
      lg.release();
      ready(s);
      return { lg, s };
    };
    const frames = async (s: ReturnType<typeof setup>) => {
      for (let i = 0; i < 6; i++) {
        frame(s);
        await tick();
      }
    };
    const { lg, s } = start({});
    await s.service.restored;
    await frames(s);
    const sent = () => s.compile.mock.calls.map(([r]) => [r.sketchPath, r.fragmentId, r.code]);
    expect(sent()).toEqual([['materials/s.glsl', 'material.s', 'one']]);
    expect(lg.saved.some((x) => x.restoring && x.sources['material.s'] === 'one')).toBe(true);
    changed('two');
    await frames(s);
    expect(sent().slice(1)).toEqual([['materials/s.glsl', 'material.s', 'two']]);
    expect(s.service.materials()?.materials).toEqual([{ id: 'a', state: 'ok', shader: 's.glsl' }]);

    // M2c: a window that connects learns the GLSL files
    const editor = connectEditor(s.endpoint);
    await tick();
    expect(editor.last('material.files')).toMatchObject({
      files: ['s.glsl'],
      materials: [{ id: 'a', state: 'ok', shader: 's.glsl' }],
      project: ['a'],
    });
    // a restored material text is no unsaved draft (its file runs); one the editor applied is
    const applied = new Map([
      ['material.s', 'text'],
      ['post.grade', 'g'],
    ]);
    expect(editorSources(applied, new Set())).toEqual({ 'post.grade': 'g' });
    expect(editorSources(new Map([['post.lines', 'x']]), new Set())).toEqual({}); // G5P3
    expect(editorSources(applied, new Set(['material.s']))).toEqual(Object.fromEntries(applied));

    // the start after a crash: skipped until its file changes
    const again = start({ sources: { 'material.s': 'one' }, restoring: true });
    await again.s.service.restored;
    await frames(again.s);
    expect(again.s.compile).not.toHaveBeenCalled();
    changed('fixed');
    await frames(again.s);
    expect(again.s.compile).toHaveBeenCalledTimes(1);
  });

  it('a restore that never ran (engine not ready in time) does not block the SDF auto-load', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const lg = deferredLastGood({
        version: 1,
        sources: { [SDF_ID]: 'float map(vec3 p) { return 1.0; }' },
        params: {},
        scene: sdfScene,
      });
      const sk = sdfSketch();
      const s = setup({ ok: true, lastGood: lg.api, sketch: sk.api });
      lg.release();
      // never ready(s): whenEngineReady times out after 30 s
      await vi.advanceTimersByTimeAsync(31_000);
      await s.service.restored;
      frame(s);
      await vi.waitFor(() => expect(sk.loads).toEqual(['sdf/sphere.glsl']));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('engine service scene mirror (SC01)', () => {
  const cube = testEntity({
    id: 'c1',
    name: 'Cube',
    parent: null,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'mesh',
    sub: 'cube',
    data: { color: [1, 0, 0] },
    components: [],
  });
  const scene = (...entities: unknown[]) => ({ version: 8, entities }) as never;

  it('mirrors snapshots and op batches; a gap asks for a resync', async () => {
    const s = setup();
    const resync: EngineEvent[] = [];
    s.client.on('sceneDoc.resync', (e) => resync.push(e));
    s.client.send({
      type: 'sceneDoc.snapshot',
      name: 'main',
      seq: 0,
      scene: scene(cube),
      runtime: scene(),
    });
    s.client.send({
      type: 'sceneDoc.ops',
      seq: 1,
      layer: 'scene',
      ops: [{ op: 'set', id: 'c1', path: ['transform', 't', 1], value: 2 }],
    });
    await tick();
    expect(s.service.scene.scene.entities[0]!.transform.t).toEqual([0, 2, 0]);
    expect(s.service.scene.seq).toBe(1);
    s.client.send({ type: 'sceneDoc.ops', seq: 3, layer: 'scene', ops: [] });
    await tick();
    expect(resync).toEqual([{ type: 'sceneDoc.resync', seq: 1 }]);
  });

  it('asks for one resync per gap: later out-of-order batches wait for the snapshot (R413, review 4b F5)', async () => {
    const s = setup();
    const resync: EngineEvent[] = [];
    s.client.on('sceneDoc.resync', (e) => resync.push(e));
    const snap = (seq: number) =>
      s.client.send({
        type: 'sceneDoc.snapshot',
        name: 'main',
        seq,
        scene: scene(cube),
        runtime: scene(),
      });
    const ops = (seq: number) =>
      s.client.send({ type: 'sceneDoc.ops', seq, layer: 'scene', ops: [] });
    snap(0);
    ops(2); // a gap
    ops(3);
    ops(4); // the batches already in flight behind it
    await tick();
    expect(resync).toEqual([{ type: 'sceneDoc.resync', seq: 0 }]);
    snap(4); // the editor's answer
    ops(5);
    await tick();
    expect(s.service.scene.seq).toBe(5);
    ops(7); // a new gap after the snapshot: asked again, once
    ops(8);
    await tick();
    expect(resync).toEqual([
      { type: 'sceneDoc.resync', seq: 0 },
      { type: 'sceneDoc.resync', seq: 5 },
    ]);
  });

  it('saves the mirrored scene in last-good (HUD tick) and starts from it', async () => {
    const saved: LastGood[] = [];
    const save = vi.fn(async (d: LastGood) => void saved.push(JSON.parse(JSON.stringify(d))));
    const s = setup({ lastGood: { load: vi.fn(async () => null), save } });
    await s.service.restored;
    s.client.send({
      type: 'sceneDoc.snapshot',
      name: 'main',
      seq: 0,
      scene: scene(cube),
      runtime: scene(),
    });
    await tick();
    s.hud();
    expect(saved.at(-1)!.scene).toEqual({ name: 'main', scene: scene(cube) });
    const n = saved.length;
    s.hud(); // unchanged: no second save
    expect(saved.length).toBe(n);

    const next = setup({
      lastGood: { load: vi.fn(async () => saved.at(-1)!), save: vi.fn(async () => {}) },
    });
    await next.service.restored;
    expect(next.service.scene.source).toBe('last-good');
    expect(next.service.scene.scene).toEqual(scene(cube));
  });
  // P401: the winning Post Process Volume authors the host post params; live moves stay
  const volume = (data: Record<string, unknown> = {}) =>
    testEntity({
      id: 'pp',
      name: 'Post Process Volume',
      parent: null,
      transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
      role: 'postProcess',
      data: { ...postProcessData(), ...data },
      components: [],
    });
  const intensityOp = (value: number) => ({
    op: 'set' as const,
    id: 'pp',
    path: rolePathOf('postProcess', 'bloom', 'intensity'),
    value,
  });

  it('P401: the volume authors the post params; a param.set moves them live until the field is edited', async () => {
    const s = setup();
    const post = () => s.host.post.values();
    s.client.send({
      type: 'sceneDoc.snapshot',
      name: 'main',
      seq: 0,
      scene: scene(volume({ tonemap: { mode: 'neutral', exposure: 1 } }), cube),
      runtime: scene(),
    });
    await tick();
    expect(post()).toMatchObject({ 'tonemap.mode': 'neutral', 'tonemap.exposure': 1 });
    s.client.send({ type: 'sceneDoc.ops', seq: 1, layer: 'scene', ops: [intensityOp(2.5)] });
    await tick();
    expect(post()['bloom.intensity']).toBe(2.5);
    // MIDI / palette: the live value; another scene edit does not undo it
    s.client.send({ type: 'param.set', id: 'bloom.intensity', value: 4 });
    s.client.send({
      type: 'sceneDoc.ops',
      seq: 2,
      layer: 'scene',
      ops: [{ op: 'set', id: 'c1', path: ['transform', 't', 1], value: 2 }],
    });
    await tick();
    expect(post()['bloom.intensity']).toBe(4);
    expect(roleDataOf(s.service.scene.scene.entities[0]!)['bloom']).toMatchObject({
      intensity: 2.5, // the authored value is not rewritten by the live move
    });
    // editing the field applies the authored value again
    s.client.send({ type: 'sceneDoc.ops', seq: 3, layer: 'scene', ops: [intensityOp(3)] });
    await tick();
    expect(post()['bloom.intensity']).toBe(3);
    // the volume deleted: the neutral post (bloom off)
    s.client.send({
      type: 'sceneDoc.ops',
      seq: 4,
      layer: 'scene',
      ops: [{ op: 'remove', id: 'pp' }],
    });
    await tick();
    expect(post()['bloom.enabled']).toBe(false);
    expect(post()['tonemap.mode']).toBe('aces');
  });

  it('FP1: the volume switches the full pass; opening Stage 3 right after keeps the new value', async () => {
    const s = setup();
    attachOutputSurfaces(s.surfaces, 'stage3', { width: 16, height: 9 } as HTMLCanvasElement);
    const post = () => s.host.post.values();
    s.client.send({
      type: 'sceneDoc.snapshot',
      name: 'main',
      seq: 0,
      scene: scene(volume()),
      runtime: scene(),
    });
    await tick();
    s.hud(); // the last known values: the pass is off
    expect(post()['fullpass.enabled']).toBe(false);
    const path = rolePathOf('postProcess', 'fullpass', 'enabled');
    s.client.send({
      type: 'sceneDoc.ops',
      seq: 1,
      layer: 'scene',
      ops: [{ op: 'set', id: 'pp', path, value: true }],
    });
    await tick();
    expect(post()['fullpass.enabled']).toBe(true);
    s.client.send({ type: 'stage3.setOpen', open: true });
    await tick();
    expect(vi.mocked(createStage3Runtime)).toHaveBeenCalled();
    expect(post()['fullpass.enabled']).toBe(true);
  });

  it('F4R: a material only a script names is read and drawn; Stop gives the authored one back', async () => {
    const disk: Record<string, string> = {
      'a.material.json': JSON.stringify({ version: 1, id: 'a' }),
      'b.material.json': JSON.stringify({ version: 1, id: 'b', shader: 'b.glsl' }),
      'b.glsl': 'bee',
    };
    const api = {
      list: async () => Object.keys(disk),
      load: async (_n: string, file: string) => disk[file],
      save: async () => {},
      watchFolder: (_folder: string, on: FolderWatchHandlers) => {
        on.onFiles([]);
        return () => {};
      },
    } as unknown as PreloadApi['sketch'];
    let named = 'b';
    const Paint = defineComponent({
      id: 'f4rPaint',
      props: {},
      update: (self, ctx) => ctx.write(self.entity, rolePathOf('mesh', 'material'), named),
    });
    registerModule(moduleRegistry, defineModule({ name: 'f4r-paint', components: [Paint] }));
    const mesh = testEntity({
      id: 'm1',
      name: 'Mesh',
      parent: null,
      transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
      role: 'mesh',
      sub: 'cube',
      data: { material: 'a' },
    } as never);
    const s = setup({ ok: true, sketch: api });
    try {
      const editor = connectEditor(s.endpoint);
      s.client.send({
        type: 'sceneDoc.snapshot',
        name: 'main',
        seq: 0,
        scene: scene({
          ...mesh,
          components: primaryAnd(mesh, [{ id: 'p', type: 'f4rPaint', data: {} }]),
        }),
        runtime: scene(),
      });
      await tick();
      const frames = async (n = 8) => {
        for (let i = 0; i < n; i++) {
          for (const c of [...s.host.clients].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)))
            if ((c.order ?? 0) < 0)
              c.frame({
                timestamp: 0,
                time: 0.1,
                dt: 1 / 60,
                steps: 1,
                fixedDt: 1 / 120,
                simDt: 1 / 120,
                index: i,
              } as never);
          await tick();
        }
      };
      const told = () =>
        (editor.last('material.files') as { materials: { id: string; state: string }[] }).materials;
      const pending = async () => (await s.client.request('export.ready', {})).pending;
      await frames();
      expect(told()).toMatchObject([{ id: 'a', state: 'ok' }]);
      expect(s.compile).not.toHaveBeenCalled();

      s.client.send({ type: 'play.set', playing: true, restart: true });
      await tick();
      await frames(1);
      // the script has written it: it is on its way, whatever was read so far
      expect(await pending()).toEqual(['material file b.material.json']);
      await frames();
      expect(told()).toMatchObject([{ id: 'b', state: 'ok' }]);
      expect(s.compile.mock.calls.map(([r]) => r.sketchPath)).toEqual(['materials/b.glsl']);

      // one that has no file (a web export holds the authored ones only): said once, not waited for
      named = 'none';
      await frames(20);
      expect(await pending()).toEqual([]);
      expect(told()).toMatchObject([{ id: 'none', state: 'missing' }]);
      expect(s.service.materialsHandle()!.source.waiting('none')).toBe(false);
      const said = s.events.filter(
        (e) => e.type === 'function.diagnostics' && e.id === 'materials/none.material.json',
      );
      expect(said).toMatchObject([
        { diagnostics: [{ message: expect.stringMatching(/no such/) }] },
      ]);

      s.client.send({ type: 'play.set', playing: false, restart: true });
      await tick();
      await frames();
      expect(told()).toMatchObject([{ id: 'a', state: 'ok' }]);
    } finally {
      s.service.dispose();
    }
  });

  it('RV02: a script write to the volume data reaches the post params (the effective scene)', async () => {
    const Bloom = defineComponent({
      id: 'rv02Bloom',
      props: {},
      // the volume data's nested groups are not script-writable; its top-level `enabled` is
      update: (self, ctx) => ctx.write(self.entity, rolePathOf('postProcess', 'enabled'), false),
    });
    registerModule(moduleRegistry, defineModule({ name: 'rv02-post', components: [Bloom] }));
    try {
      const s = setup();
      const post = () => s.host.post.values();
      s.client.send({
        type: 'sceneDoc.snapshot',
        name: 'main',
        seq: 0,
        scene: scene(
          ((v) => ({
            ...v,
            components: primaryAnd(v, [{ id: 'b', type: 'rv02Bloom', data: {} }]),
          }))(
            volume({
              bloom: { ...(postProcessData()['bloom'] as object), enabled: true, intensity: 2.5 },
            }),
          ),
        ),
        runtime: scene(),
      });
      await tick();
      expect(post()['bloom.intensity']).toBe(2.5);
      s.client.send({ type: 'play.set', playing: true, restart: true });
      await tick();
      // the host frame's clients before the stage-3 views (the scripts, then the volume sync)
      const runBeforeViews = () => {
        for (const c of [...s.host.clients].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)))
          if ((c.order ?? 0) < 0) c.frame(frame as never);
      };
      const frame = {
        timestamp: 0,
        time: 0.1,
        dt: 1 / 60,
        steps: 1,
        fixedDt: 1 / 120,
        simDt: 1 / 120,
        index: 0,
      };
      runBeforeViews();
      expect(post()['bloom.enabled']).toBe(false); // the volume off: the neutral post
      // Stop drops the patch: the authored value again
      s.client.send({ type: 'play.set', playing: false, restart: true });
      await tick();
      runBeforeViews();
      expect(post()['bloom.enabled']).toBe(true);
      expect(post()['bloom.intensity']).toBe(2.5);
    } finally {
      moduleRegistry.modules.delete('rv02-post');
    }
  });

  it('P401 / P402: at start the last-good scene authors the post; the saved live params do not come back', async () => {
    const lastGood = {
      load: vi.fn(async (): Promise<LastGood> => ({
        version: 1,
        sources: {},
        params: { 'bloom.intensity': 4 },
        scene: { name: 'main', scene: scene(volume({ tonemap: { mode: 'none', exposure: 0 } })) },
      })),
      save: vi.fn(async () => {}),
    };
    const s = setup({ lastGood });
    await s.service.restored;
    expect(s.host.post.values()['tonemap.mode']).toBe('none');
    expect(s.host.post.values()['bloom.intensity']).not.toBe(4);
  });
});

// P403 (decision 0015 Q83 / Q85): live values of the running app session survive an output reload
describe('engine service session values (P403)', () => {
  const snap = (name = 'main') =>
    ({
      type: 'sceneDoc.snapshot',
      name,
      seq: 0,
      scene: { version: 8, entities: [] },
      runtime: { version: 8, entities: [] },
    }) as never;
  const api = (stored: Record<string, unknown>) => {
    const save = vi.fn(async (...a: [Record<string, unknown>]) => void a);
    return { save, api: { load: vi.fn(async () => stored), save } as never };
  };

  it('a new page resumes the previous page values after the scene, with no scene write', async () => {
    const sv = api({ 'bloom.intensity': 4.5, 'bloom.enabled': false, 'render.resolution': '720p' });
    const s = setup({ sessionValues: sv.api });
    await tick();
    expect(s.host.post.values()['bloom.intensity']).not.toBe(4.5); // waits for a scene
    s.client.send(snap());
    await tick();
    expect(s.host.post.values()['bloom.intensity']).toBe(4.5);
    expect(s.host.post.values()['bloom.enabled']).toBe(false);
    expect(s.service.scene.seq).toBe(0); // the mirror only follows the editor
  });

  it('an empty store (a fresh app) leaves the authored values', async () => {
    const sv = api({});
    const s = setup({ sessionValues: sv.api });
    const before = s.host.post.values()['bloom.intensity'];
    s.client.send(snap());
    await tick();
    expect(s.host.post.values()['bloom.intensity']).toBe(before);
  });

  it('does not send the page defaults before it resumed; sends changes after, <= 4 Hz', async () => {
    const sv = api({ 'bloom.intensity': 4.5 });
    const s = setup({ sessionValues: sv.api });
    await tick();
    s.hud();
    expect(sv.save).not.toHaveBeenCalled(); // no scene yet: not resumed
    s.client.send(snap());
    await tick();
    s.hud();
    expect(sv.save).toHaveBeenCalledTimes(1);
    expect(sv.save.mock.calls[0]![0]).toMatchObject({ 'bloom.intensity': 4.5 });
    expect('render.resolution' in sv.save.mock.calls[0]![0]).toBe(false); // a setting
    s.hud(); // unchanged
    expect(sv.save).toHaveBeenCalledTimes(1);
  });

  it('a param moved by the editor before the resume is not overridden', async () => {
    const sv = api({ 'bloom.intensity': 4.5 });
    const s = setup({ sessionValues: sv.api });
    s.client.send({ type: 'param.set', id: 'bloom.intensity', value: 2 });
    s.client.send(snap());
    await tick();
    expect(s.host.post.values()['bloom.intensity']).toBe(2);
  });
});

// M3R2: the live params of the project's files (materials, post passes)
describe('engine service session values: material.* / post.<id>.* (M3R2)', () => {
  const snap = (entities: unknown[] = []) =>
    ({
      type: 'sceneDoc.snapshot',
      name: 'main',
      seq: 0,
      scene: { version: 8, entities },
      runtime: { version: 8, entities: [] },
    }) as never;

  /** A material or post pass of the project whose file asks for `level` = 0.2. */
  const fileParams = (id: string, level = 0.2) =>
    createParamSet(
      defineParams(id, [{ id: 'level', label: 'level', type: 'float', default: level }]),
    );

  it('C2: only what is not the file`s value is saved; of a param a timeline holds, its base', async () => {
    const save = vi.fn(async (...a: [Record<string, unknown>]) => void a);
    const s = setup({ sessionValues: { load: async () => ({}), save } as never });
    const sets = ['material.a', 'material.held', 'post.glow', 'post.held'].map((id) => {
      const set = fileParams(id);
      addFileParamSet(s.host.post, set);
      return set;
    });
    s.client.send(snap());
    await tick();
    let clock = Date.now();
    const now = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    const saved = () => {
      clock += 1000; // past the session sender's 250 ms gap
      s.hud();
      const last = save.mock.calls.at(-1)![0];
      return Object.fromEntries(
        Object.entries(last).filter(([id]) => /^(material|post)\./.test(id)),
      );
    };
    const hold = (set: (typeof sets)[number]) => {
      holdParam(set, 'level');
      writeHeldParam(set, 'level', 0.9);
    };
    hold(sets[1]!);
    hold(sets[3]!);
    expect(saved()).toEqual({});
    for (const { id } of sets) s.host.post.set(`${id}.level`, 0.5);
    expect(saved()).toEqual(Object.fromEntries(sets.map(({ id }) => [`${id}.level`, 0.5])));
    for (const { id } of sets) s.host.post.set(`${id}.level`, 0.2); // back to the file's
    expect(saved()).toEqual({});
    now.mockRestore();
  });

  it('MT1: `param.drag` marks what the editor drags, until it ends or the editor reloads', async () => {
    const s = setup();
    const { dragged } = s.host.post.files;
    const ids = ['material.a.x', 'post.b.y'];
    s.client.send({ type: 'param.drag', ids, on: true });
    await tick();
    expect([...dragged]).toEqual(ids);
    s.client.send({ type: 'param.drag', ids: ids.slice(0, 1), on: false });
    await tick();
    expect([...dragged]).toEqual(ids.slice(1));
    connectEditor(s.endpoint);
    expect(dragged.size).toBe(0);
  });

  it('C1: a value set before the material is read (the end of a drag a reload cut) wins over the session', async () => {
    const disk: Record<string, string> = {
      'a.material.json': JSON.stringify({ version: 1, id: 'a', values: { roughness: 0.3 } }),
    };
    const sketch = {
      list: async () => Object.keys(disk),
      load: async (_n: string, file: string) => disk[file],
      save: async () => {},
      watchFolder: (_folder: string, on: FolderWatchHandlers) => (on.onFiles([]), () => {}),
    } as unknown as PreloadApi['sketch'];
    const load = async () => ({ 'material.a.roughness': 0.9, 'material.a.metallic': 0.8 });
    const s = setup({ ok: true, sketch, sessionValues: { load, save: async () => {} } as never });
    s.client.send({ type: 'param.set', id: 'material.a.roughness', value: 0.5 });
    const mesh = testEntity({ id: 'm1', role: 'mesh', sub: 'cube', data: { material: 'a' } });
    s.client.send(snap([mesh]));
    await tick();
    for (let i = 0; i < 8; i++) {
      for (const c of s.host.clients) if ((c.order ?? 0) < 0) c.frame({} as never);
      await tick();
    }
    expect(s.host.post.values()).toMatchObject({
      ...{ 'material.a.roughness': 0.5, 'material.a.metallic': 0.8 },
    });
    // a material no mesh uses, and a param it does not have: refused as before
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    s.client.send({ type: 'param.set', id: 'material.b.roughness', value: 0.5 });
    s.client.send({ type: 'param.set', id: 'material.a.nope', value: 0.5 });
    await tick();
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});

// FU3: a session of before the free particles were lanes knows their Throttle by its old id only
describe('engine service session values: vfx.free-particles.* (FU3)', () => {
  const T = 'vfx.free-particles.throttle';
  const free = testEntity({
    id: 'dust',
    name: 'Dust',
    components: [{ id: 'c', type: 'particles', data: { lane: 'free-particles' } }],
  });
  const resumed = async (
    stored: Record<string, unknown>,
    entities: object[],
    user: Record<string, number> = {},
  ) => {
    const save = vi.fn(async (...a: [Record<string, unknown>]) => void a);
    const s = setup({ sessionValues: { load: async () => stored, save } as never });
    for (const [id, value] of Object.entries(user)) s.client.send({ type: 'param.set', id, value });
    s.client.send({
      type: 'sceneDoc.snapshot',
      name: 'main',
      seq: 0,
      scene: { version: 8, entities },
      runtime: { version: 8, entities: [] },
    } as never);
    await tick();
    s.hud();
    const sent = save.mock.calls.at(-1)![0];
    return Object.fromEntries(Object.entries(sent).filter(([id]) => id.startsWith('vfx.')));
  };

  it('is resumed and saved as the first entity value', async () => {
    expect(await resumed({ [T]: 0.4 }, [free])).toEqual({ 'vfx.dust.throttle': 0.4 });
  });

  it('never overwrites the entity value, nor one the user moved meanwhile', async () => {
    expect(await resumed({ [T]: 0.4, 'vfx.dust.throttle': 0.9 }, [free])).toEqual({
      'vfx.dust.throttle': 0.9,
    });
    expect(await resumed({ 'vfx.dust.throttle': 0.4 }, [free], { [T]: 0.8 })).toEqual({});
  });

  it('goes away when no entity runs the free particles', async () => {
    expect(await resumed({ [T]: 0.4 }, [])).toEqual({});
  });
});

// C403 (decision 0015 Q97): Restart = the output from the app-start state, nothing saved touched
describe('engine service Restart (C403)', () => {
  const ent = (id: string, actor: { type: string; sub?: string; data: Record<string, unknown> }) =>
    testEntity({
      id,
      name: id,
      parent: null,
      transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
      role: actor,
      components: [],
    });
  const volume = ent(
    'pp',
    roleSpec('postProcess', undefined, postProcessData({ 'bloom.intensity': 2.5 })),
  );
  const cube = ent('c1', roleSpec('mesh', 'cube', { color: [1, 0, 0] }));
  const doc = { version: 8, entities: [volume, cube] };
  const api = () => {
    const save = vi.fn(async (...a: [Record<string, unknown>]) => void a);
    return { save, api: { load: vi.fn(async () => ({})), save } as never };
  };

  it('time 0, particles re-seeded, live values back to the scene / defaults, session cleared; settings and the scene stay', async () => {
    const sv = api();
    const s = setup({ sessionValues: sv.api });
    const restarted: EngineEvent[] = [];
    s.client.on('scene.restarted', (ev) => restarted.push(ev));
    s.client.send({
      type: 'sceneDoc.snapshot',
      name: 'main',
      seq: 0,
      scene: doc as never,
      runtime: { version: 8, entities: [] },
    });
    await tick();
    expect(s.host.post.values()['bloom.intensity']).toBe(2.5);
    const exposure = s.host.post.values()['tonemap.exposure'];
    // live moves: a post param (palette / MIDI), a stage-3 param while the view is closed; a setting
    s.client.send({ type: 'param.set', id: 'bloom.intensity', value: 4 });
    s.client.send({ type: 'param.set', id: 'tonemap.exposure', value: 1.5 });
    s.client.send({ type: 'param.set', id: 'lighting.direct', value: 3 });
    s.client.send({ type: 'render.resolution', preset: '720p' });
    await tick();
    s.hud();
    expect(sv.save.mock.calls.at(-1)![0]).toMatchObject({
      'bloom.intensity': 4,
      'lighting.direct': 3,
    });
    const revision = s.service.scene.revision;

    s.client.send({ type: 'scene.restart' });
    await tick();
    expect(s.e.raw.resetParticles).toHaveBeenCalledTimes(1);
    expect(s.host.skipper.restartPending).toBe(true); // shader time 0 on the next host frame
    const post = s.host.post.values();
    expect(post['bloom.intensity']).toBe(2.5); // the volume's authored value
    expect(post['tonemap.exposure']).toBe(exposure); // the volume's
    expect(sv.save.mock.calls.at(-1)![0]).toEqual({}); // the session store emptied at once
    expect(restarted).toEqual([{ type: 'scene.restarted' }]);
    // the scene mirror is not touched (the editor clears its runtime layer on the event)
    expect(s.service.scene.revision).toBe(revision);
    expect(s.service.scene.scene.entities.map((e) => e.id)).toEqual(['pp', 'c1']);
    // the closed-view param is back at its default (gone from the live values); the setting stays
    const later = Date.now() + 1000; // past the session sender's 250 ms gap
    const now = vi.spyOn(Date, 'now').mockReturnValue(later);
    s.hud();
    now.mockRestore();
    const after = sv.save.mock.calls.at(-1)![0];
    expect('lighting.direct' in after).toBe(false);
    expect(after['bloom.intensity']).toBe(2.5);
    expect(s.host.preset).toBe('720p');
    // a live move after the restart works as before
    s.client.send({ type: 'param.set', id: 'bloom.intensity', value: 5 });
    await tick();
    expect(s.host.post.values()['bloom.intensity']).toBe(5);
  });

  it('no Post Process Volume: the post params go back to their defaults', async () => {
    const s = setup();
    s.client.send({
      type: 'sceneDoc.snapshot',
      name: 'main',
      seq: 0,
      scene: { version: 8, entities: [cube] } as never,
      runtime: { version: 8, entities: [] },
    });
    await tick();
    const start = s.host.post.values();
    s.client.send({ type: 'param.set', id: 'bloom.intensity', value: 7 });
    s.client.send({ type: 'param.set', id: 'bloom.enabled', value: true });
    s.client.send({ type: 'scene.restart' });
    await tick();
    expect(s.host.post.values()).toEqual(start);
  });
  it('PB03: a snapshot of another scene restarts the output from that scene (same name: no restart)', async () => {
    const sv = api();
    const s = setup({ sessionValues: sv.api });
    const restarted: EngineEvent[] = [];
    s.client.on('scene.restarted', (ev) => restarted.push(ev));
    const snap = (name: string, entities: unknown[]) =>
      s.client.send({
        type: 'sceneDoc.snapshot',
        name,
        seq: 0,
        scene: { version: 8, entities } as never,
        runtime: { version: 8, entities: [] },
      });
    snap('main', [volume, cube]);
    await tick();
    s.client.send({ type: 'param.set', id: 'bloom.intensity', value: 4 });
    await tick();
    snap('main', [volume, cube]); // a re-link / resync of the same scene keeps the live values
    await tick();
    expect(restarted).toEqual([]);
    expect(s.host.post.values()['bloom.intensity']).toBe(4);
    // what an output starting on `second` shows
    const ref = setup();
    ref.client.send({
      type: 'sceneDoc.snapshot',
      name: 'second',
      seq: 0,
      scene: { version: 8, entities: [cube] } as never,
      runtime: { version: 8, entities: [] },
    });
    await tick();
    const start = ref.host.post.values();
    snap('second', [cube]); // no volume: every post param at its default
    await tick();
    expect(restarted).toEqual([{ type: 'scene.restarted' }]);
    expect(s.host.post.values()).toEqual(start);
    expect(s.e.raw.resetParticles).toHaveBeenCalledTimes(1);
    expect(s.service.scene.name).toBe('second');
    snap('main', [volume, cube]); // back: the volume's authored values again
    await tick();
    expect(s.host.post.values()['bloom.intensity']).toBe(2.5);
    expect(restarted).toHaveLength(2);
  });
});

describe('engine service Play / Stop (P404)', () => {
  const port = () =>
    ({
      postMessage: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      close: () => {},
    }) as never;
  const snapshot = (x: number) => ({
    type: 'sceneDoc.snapshot' as const,
    name: 'main',
    seq: 0,
    scene: {
      version: 8,
      entities: [
        testEntity({
          id: 'c1',
          name: 'c1',
          parent: null,
          transform: { t: [x, 0, 0], r: rot(), s: [1, 1, 1] },
          role: 'mesh',
          sub: 'cube',
          data: { color: [1, 0, 0] },
          components: [],
        }),
      ],
    } as never,
    runtime: { version: 8 as const, entities: [] },
  });

  it('starts in Edit; play.set mirrors the editor and runs the restart path when asked', async () => {
    const s = setup();
    const states: EngineEvent[] = [];
    s.client.on('play.state', (ev) => states.push(ev));
    expect(s.service.playing()).toBe(false);
    s.client.send({ type: 'play.set', playing: true, restart: true });
    await tick();
    expect(s.service.playing()).toBe(true);
    expect(s.e.raw.resetParticles).toHaveBeenCalledTimes(1);
    expect(s.host.skipper.restartPending).toBe(true);
    s.client.send({ type: 'play.set', playing: false, restart: true });
    await tick();
    expect(s.service.playing()).toBe(false);
    expect(s.e.raw.resetParticles).toHaveBeenCalledTimes(2); // Stop: back to the app-start state
    // a new link re-sends the state without a restart
    s.client.send({ type: 'play.set', playing: true, restart: false });
    await tick();
    expect(s.e.raw.resetParticles).toHaveBeenCalledTimes(2);
    expect(states).toEqual([
      { type: 'play.state', playing: true },
      { type: 'play.state', playing: false },
      { type: 'play.state', playing: true },
    ]);
  });

  it('with an editor linked, Restart / Play requests go to the editor (it owns the state)', async () => {
    const s = setup();
    const requests: EngineEvent[] = [];
    s.client.on('play.request', (ev) => requests.push(ev));
    s.service.linkSceneTab(port());
    s.client.send({ type: 'scene.restart' });
    s.client.send({ type: 'play.request', action: 'standalone' });
    s.client.send({ type: 'play.request', action: 'bogus' as never });
    await tick();
    expect(requests).toEqual([
      { type: 'play.request', action: 'restart' },
      { type: 'play.request', action: 'standalone' },
    ]);
    expect(s.e.raw.resetParticles).not.toHaveBeenCalled();
    // no editor: Restart restarts the output itself (C403); Play is ignored
    s.service.linkSceneTab(null);
    s.client.send({ type: 'scene.restart' });
    s.client.send({ type: 'play.request', action: 'toggle' });
    await tick();
    expect(requests).toHaveLength(2);
    expect(s.e.raw.resetParticles).toHaveBeenCalledTimes(1);
    expect(s.service.playing()).toBe(false);
  });

  it('RV02: output-side requests are absolute (toggle -> play / stop) and the same one at once goes once', async () => {
    const s = setup();
    const requests: string[] = [];
    s.client.on('play.request', (ev) => requests.push(ev.action));
    s.service.linkSceneTab(port());
    let t = 1000;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => t);
    try {
      // a key and a MIDI edge in the same moment, in Edit: one Play (not Play then Stop)
      s.client.send({ type: 'play.request', action: 'toggle' });
      s.client.send({ type: 'play.request', action: 'toggle' });
      await tick();
      expect(requests).toEqual(['play']);
      s.client.send({ type: 'play.set', playing: true, restart: true });
      t += 200;
      s.client.send({ type: 'play.request', action: 'toggle' }); // while playing: Stop
      await tick();
      expect(requests).toEqual(['play', 'stop']);
      // Restart from two sources at once: one request
      t += 200;
      s.client.send({ type: 'scene.restart' });
      s.client.send({ type: 'scene.restart' });
      await tick();
      expect(requests).toEqual(['play', 'stop', 'restart']);
      t += 200; // a deliberate second press later goes through
      s.client.send({ type: 'scene.restart' });
      await tick();
      expect(requests).toEqual(['play', 'stop', 'restart', 'restart']);
    } finally {
      now.mockRestore();
    }
  });

  it('RV02: play.link reports the running Play (target, override, runtime) and whether the editor re-linked', async () => {
    const s = setup();
    s.service.linkSceneTab(port());
    expect(await s.client.request('play.link', {})).toEqual({
      playing: false,
      target: null,
      relinked: false,
      scene: null,
    });
    s.client.send(snapshot(1));
    s.client.send({ type: 'play.set', playing: true, restart: true, target: 'standalone' });
    s.client.send(snapshot(9)); // the override
    await tick();
    s.service.linkSceneTab(null); // the editor reloads
    s.service.linkSceneTab(port());
    const link = await s.client.request('play.link', {});
    expect(link.playing).toBe(true);
    expect(link.target).toBe('standalone');
    expect(link.relinked).toBe(true);
    expect(link.scene!.name).toBe('main');
    expect((link.scene!.scene.entities[0] as { transform: { t: number[] } }).transform.t[0]).toBe(
      9,
    );
    expect(link.scene!.runtime.entities).toEqual([]);
    // the re-linked editor adopted it: play.set without a restart keeps Play, nothing restarts
    s.client.send({ type: 'play.set', playing: true, restart: false, target: 'standalone' });
    await tick();
    expect(s.service.playing()).toBe(true);
    expect(s.e.raw.resetParticles).toHaveBeenCalledTimes(1);
  });

  it('RV02: an output reload while playing: the override snapshot comes first, last-good still keeps the authored scene', async () => {
    const saved: Array<Record<string, unknown>> = [];
    const s = setup({
      lastGood: {
        load: vi.fn(async () => null),
        save: vi.fn(async (d) => void saved.push(JSON.parse(JSON.stringify(d)))),
      },
    });
    await s.service.restored;
    const authored = snapshot(1).scene;
    s.client.send(snapshot(9)); // the editor's override (it is playing)
    s.client.send({
      type: 'play.set',
      playing: true,
      restart: false,
      target: 'pie',
      authored: { name: 'main', scene: authored },
    });
    await tick();
    const later = Date.now() + 5000;
    const now = vi.spyOn(Date, 'now').mockReturnValue(later);
    s.hud();
    now.mockRestore();
    const doc = saved.at(-1) as {
      scene: { scene: { entities: { transform: { t: number[] } }[] } };
    };
    expect(doc.scene.scene.entities[0]!.transform.t[0]).toBe(1);
  });

  it('RV02: a re-link play.set without the authored scene never saves the override as authored', async () => {
    const saved: Array<Record<string, unknown>> = [];
    const s = setup({
      lastGood: {
        load: vi.fn(async () => null),
        save: vi.fn(async (d) => void saved.push(JSON.parse(JSON.stringify(d)))),
      },
    });
    await s.service.restored;
    s.client.send(snapshot(9)); // an override
    s.client.send({ type: 'play.set', playing: true, restart: false });
    await tick();
    const later = Date.now() + 5000;
    const now = vi.spyOn(Date, 'now').mockReturnValue(later);
    s.hud();
    now.mockRestore();
    expect(saved.length).toBeGreaterThan(0);
    for (const d of saved) {
      const sc = (d as { scene?: { scene: { entities: { transform: { t: number[] } }[] } } }).scene;
      expect(sc?.scene.entities[0]?.transform.t[0]).not.toBe(9);
    }
  });

  it('last-good keeps the authored scene while playing (not the Play override)', async () => {
    const saved: Array<Record<string, unknown>> = [];
    const s = setup({
      lastGood: {
        load: vi.fn(async () => null),
        save: vi.fn(async (d) => void saved.push(JSON.parse(JSON.stringify(d)))),
      },
    });
    await s.service.restored;
    s.client.send(snapshot(1));
    await tick();
    s.client.send({ type: 'play.set', playing: true, restart: true });
    s.client.send(snapshot(9)); // the Play override reaches the mirror
    await tick();
    expect(s.service.scene.scene.entities[0]!.transform.t[0]).toBe(9);
    const later = Date.now() + 5000;
    const now = vi.spyOn(Date, 'now').mockReturnValue(later);
    s.hud();
    now.mockRestore();
    const doc = saved.at(-1) as {
      scene: { scene: { entities: { transform: { t: number[] } }[] } };
    };
    expect(doc.scene.scene.entities[0]!.transform.t[0]).toBe(1);
  });
});

describe('FU2: the acceleration apply reaches the stage-3 lanes of freeParticles', () => {
  const ACCEL = 'free-particles.acceleration';
  const TEXT = 'vec3 acceleration(vec3 p, vec3 v, float t) { return -p; }\n';
  const sourceOf = () => effectModulesForLane('freeParticles').get('acceleration')!.source;
  const withLanes = (o: Parameters<typeof setup>[0]) => {
    const s = setup(o);
    const run = freeLaneRun();
    const layer = createVfxLayer({
      instances: ['f1', 'f2'].map((id) => ({ id, def: run.def, modules: run.modules })),
      log: { info: () => {}, warn: () => {} },
    });
    setActiveVfxLayer(layer);
    const lanes = () => layer.lanes.map((l) => l.source.modules.get('acceleration')!.source);
    return { ...s, layer, lanes };
  };
  const edited = { ...structuredClone(FREE_PARTICLES_VFX), name: 'Edited' };

  it('one compile; every lane and new lanes run the applied text', async () => {
    const s = withLanes({ ok: true });
    const r = await s.client.request('function.apply', { id: ACCEL, text: TEXT });
    expect(r.status).toBe('applied');
    expect(s.compile).toHaveBeenCalledTimes(1);
    expect(s.lanes()).toEqual([accelerationModuleSource(TEXT), accelerationModuleSource(TEXT)]);
    expect(sourceOf()).toBe(accelerationModuleSource(TEXT));
    s.service.dispose();
  });

  it('a compile or Engine build that fails, or a stale one, changes no lane', async () => {
    const down = withLanes({});
    const before = down.lanes();
    await down.client.request('function.apply', { id: ACCEL, text: TEXT });
    expect(down.lanes()).toEqual(before);
    down.service.dispose();
    for (const status of ['failed', 'stale'] as const) {
      const s = withLanes({ ok: true });
      s.e.raw.applyCompute.mockResolvedValue({
        kind: 'compute',
        revision: 1,
        status,
        messages: [],
        pipelineError: status === 'failed' ? { kind: 'pipeline', message: 'nope' } : null,
        timings: { moduleMs: 0, compilationInfoMs: 0, pipelineMs: 0, firstFrameAt: null },
        deviceLost: null,
      });
      await s.client.request('function.apply', { id: ACCEL, text: TEXT });
      const r = await rebuildActiveFreeEffect(edited);
      expect(r.map((l) => [l.lane, l.status])).toEqual([
        ['f1', status],
        ['f2', status],
      ]);
      expect(s.lanes()).toEqual(before);
      expect(laneDefVfxLayer(s.layer, 'f1').name).toBe(FREE_PARTICLES_VFX.name);
      expect(sourceOf()).toBe(before[0]);
      s.service.dispose();
    }
  });

  it('an edit of the effect rebuilds the Engine and the lanes with one compile, named by entity', async () => {
    const s = withLanes({ ok: true });
    await s.client.request('function.apply', { id: ACCEL, text: TEXT });
    s.compile.mockClear();
    s.e.raw.applyCompute.mockClear();
    const r = await rebuildActiveFreeEffect(edited);
    expect(r).toMatchObject([
      { lane: 'f1', status: 'applied' },
      { lane: 'f2', status: 'applied' },
    ]);
    expect(s.compile).toHaveBeenCalledTimes(1);
    expect(s.e.raw.applyCompute).toHaveBeenCalledTimes(1);
    expect(laneDefVfxLayer(s.layer, 'f2').name).toBe('Edited');
    expect(s.lanes()[1]).toBe(accelerationModuleSource(TEXT)); // the applied text, not the default
    s.service.dispose();
  });

  it('FU4: a page with its own effect: lanes start from it without a compile, an apply keeps it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = withLanes({
      ok: true,
      acquireDevice: true,
      freeEffect: { def: edited, modules: freeLaneRun().modules },
    });
    expect(s.compile).not.toHaveBeenCalled();
    const names = () => ['f1', 'f2'].map((id) => laneDefVfxLayer(s.layer, id).name);
    expect(names()).toEqual(['Edited', 'Edited']);
    await s.client.request('function.apply', { id: ACCEL, text: TEXT });
    expect(s.compile).toHaveBeenCalledTimes(1);
    expect(names()).toEqual(['Edited', 'Edited']);
    expect(s.lanes()).toEqual([accelerationModuleSource(TEXT), accelerationModuleSource(TEXT)]);
    s.service.dispose();
    expect(freeLaneRun().def.name).toBe(FREE_PARTICLES_VFX.name);
    warn.mockRestore();
  });

  it('a page without the Engine (the web player): the lanes take the apply', async () => {
    const s = withLanes({ ok: true, acquireDevice: true });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = await s.client.request('function.apply', { id: ACCEL, text: TEXT });
    expect(r.status).toBe('applied');
    expect(s.e.raw.applyCompute).not.toHaveBeenCalled();
    expect(s.lanes()[0]).toBe(accelerationModuleSource(TEXT));
    s.service.dispose();
    warn.mockRestore();
  });
});

describe('VX1c: expressions and other module files in the freeParticles effect itself', () => {
  const ACCEL = 'free-particles.acceleration';
  const T1 = 'vec3 acceleration(vec3 p, vec3 v, float t) { return -p; }\n';
  const T2 = 'vec3 acceleration(vec3 p, vec3 v, float t) { return -2.0 * p; }\n';
  const MARK = `/* rr-module
{
  "doc": "Mark.",
  "reads": ["particle.velocity"],
  "writes": ["particle.velocity"],
  "params": { "amount": {"type": "float", "default": 1, "doc": "Mark."} }
}
*/
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime, float amount) {
    particle.velocity.w = amount;
}
`;
  const insert = (value: object) => ({ op: 'insert' as const, path: ['update'], value });
  const GAIN = insert({ id: 'gain', module: 'Value', params: { value: 2 } });
  const EXPR = insert({
    id: 'mark',
    module: 'mark.glsl',
    params: { amount: { expr: 'local.gain * 3.0' } },
  });
  const sc = loadShaderCompiler();

  /** The service with the real compiler, two lanes of the effect, and the project's documents. */
  const project = (files = new Map([['mark.glsl', MARK]])) => {
    const load = async (_d: string, file?: string, fallback?: string) => {
      const text = files.get(file!) ?? fallback;
      if (text === undefined) throw new Error('ENOENT');
      files.set(file!, text);
      return text;
    };
    const docs = createVfxDocs({
      sketch: {
        list: async () => [...files.keys()].sort(),
        load,
        save: async (_d, text, file) => void files.set(file!, text),
        replace: async (_d, file, text, expected) => {
          const current = files.get(file) ?? null;
          if (current !== expected) return { ok: false, current };
          files.set(file, text);
          return { ok: true };
        },
      },
      loadModules: effectModulesLoader(load),
      rebuild: (_id, def, modules) => rebuildActiveFreeEffect(def, modules),
      lanesOf: () => [],
      bindings: () => [],
      log: () => {},
    });
    const s = setup({
      ok: true,
      compileModule: (id, source) => sc.compileVfxModule(id, source),
      vfx: { docs, call: async () => ({ ok: true, result: null }) as never },
    });
    const run = freeLaneRun();
    const layer = createVfxLayer({
      instances: ['f1', 'f2'].map((id) => ({ id, def: run.def, modules: run.modules })),
      log: { info: () => {}, warn: () => {} },
    });
    setActiveVfxLayer(layer);
    /** Per lane: the acceleration text's module source, and whether the expression is there. */
    const lanes = () =>
      layer.lanes.map((l) => [
        l.source.modules.get('acceleration')!.source,
        l.source.modules.has('mark.amount'),
        l.source.modules.has('mark'),
      ]);
    const accel = (text: string) => s.client.request('function.apply', { id: ACCEL, text });
    const vfx = (...ops: Parameters<typeof applyVfxOps>[2]) =>
      applyVfxOps(docs, 'freeParticles', ops);
    /** The post kernel the Engine got last. */
    const engineKernel = () => (s.e.raw.applyCompute.mock.lastCall![0] as { post: string }).post;
    const diagnostics = () =>
      s.events.flatMap((e) =>
        e.type === 'function.diagnostics' && e.id === ACCEL ? [e.diagnostics.length] : [],
      );
    return { ...s, docs, files, lanes, accel, vfx, engineKernel, diagnostics };
  };
  const both = (text: string, extra: boolean) => {
    const lane = [accelerationModuleSource(text), extra, extra];
    return [lane, lane];
  };

  it('an edit builds in the Engine and in every lane; an acceleration apply keeps it, and the reverse', async () => {
    const s = project();
    await readVfxDoc(s.docs, 'freeParticles');
    await s.accel(T1);
    const r = await s.vfx(GAIN, EXPR);
    expect(r).toMatchObject({ status: 'applied', errors: [] });
    expect(s.lanes()).toEqual(both(T1, true));
    expect(s.engineKernel()).toContain('xp_mark_amount(');
    expect(s.engineKernel()).toContain('vm_mark_module(');
    expect((await s.accel(T2)).status).toBe('applied');
    expect(s.lanes()).toEqual(both(T2, true));
    expect(s.engineKernel()).toContain('xp_mark_amount(');
    const before = s.engineKernel();
    // the module file's own editor
    const m = await applyModuleText(
      s.docs,
      'mark.glsl',
      MARK.replace('= amount', '= amount + 1.0'),
    );
    expect(m).toMatchObject({ users: 1, errors: [] });
    expect(s.engineKernel()).not.toBe(before);
    expect(s.engineKernel()).toContain('xp_mark_amount(');
    expect(s.lanes()).toEqual(both(T2, true));
    s.service.dispose();
  });

  it('a start from the edited file runs it', async () => {
    const a = project();
    await readVfxDoc(a.docs, 'freeParticles');
    await a.vfx(GAIN, EXPR);
    a.service.dispose();
    resetActiveVfxLayer();
    const b = project(a.files);
    await vi.waitFor(() => expect(b.lanes()[1]![1]).toBe(true));
    expect(b.lanes().map((l) => l.slice(1))).toEqual([
      [true, true],
      [true, true],
    ]);
    b.service.dispose();
  });

  it('an error in one keeps both as they run, and is reported at its own place', async () => {
    const s = project();
    await readVfxDoc(s.docs, 'freeParticles');
    await s.accel(T1);
    await s.vfx(GAIN, EXPR);
    await tick();
    const seen = s.diagnostics().length;
    // the expression: the edit's answer names the param, nothing in the function editor
    const expr = { expr: 'local.gain * nope' };
    const bad = await s.vfx({
      op: 'set',
      path: ['update', 'mark', 'params', 'amount'],
      value: expr,
    });
    expect(bad).toMatchObject({ status: 'failed', stage: 'validate' });
    expect(bad.errors.join()).toContain('mark.amount');
    await tick();
    expect(s.diagnostics()).toHaveLength(seen);
    expect(s.lanes()).toEqual(both(T1, true));
    // the function: its editor, and it stays there when the effect is edited next
    const broken = await s.accel(T1.replace('-p', '-nope'));
    expect(broken.status).toBe('compile-failed');
    expect(s.lanes()).toEqual(both(T1, true));
    await s.vfx({ op: 'set', path: ['update', 'gain', 'params', 'value'], value: 5 });
    expect(s.lanes()).toEqual(both(T1, true));
    await tick();
    expect(s.diagnostics().at(-1)).toBeGreaterThan(0);
    s.service.dispose();
  });

  it('both at once, in either order: neither is dropped', async () => {
    const s = project();
    await readVfxDoc(s.docs, 'freeParticles');
    const [a, v] = await Promise.all([s.accel(T1), s.vfx(GAIN, EXPR)]);
    expect([a.status, v.status]).toEqual(['applied', 'applied']);
    expect(s.lanes()).toEqual(both(T1, true));
    // the effect's rebuild is under way when the function's apply comes
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const applied = await s.e.raw.applyCompute({}, 0);
    s.e.raw.applyCompute.mockImplementationOnce(async () => (await gate, applied));
    const undo = s.vfx({ op: 'remove', path: ['update', 'mark'] });
    await vi.waitFor(() => expect(s.e.raw.applyCompute.mock.results.length).toBeGreaterThan(3));
    const later = s.accel(T2);
    await tick();
    release();
    expect([(await undo).status, (await later).status]).toEqual(['applied', 'applied']);
    expect(s.lanes()).toEqual(both(T2, false));
    s.service.dispose();
  });

  it('the shipped effect: the same kernels, and an edit without expressions compiles the function only', async () => {
    const s = project();
    await readVfxDoc(s.docs, 'freeParticles');
    await s.accel(T1);
    const kernel = s.engineKernel();
    s.compile.mockClear();
    const { def } = freeLaneRun();
    await rebuildActiveFreeEffect(def, s.docs.files.get('freeParticles')!.modules);
    expect(s.engineKernel()).toBe(kernel);
    expect(s.compile).toHaveBeenCalledTimes(1);
    s.service.dispose();
  });
});
