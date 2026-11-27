import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CompileRequest } from '../../../shared/compiler-protocol';
import type { Engine, EngineStatus } from '../engine/engine';
import { resetActiveField } from '../stage3/field/active-field';
import { resetActiveVfxLayer } from '../stage3/vfx/active-layer';
import type { MonitorName } from '../../../shared/monitors';
import type { EngineCommand, EngineEvent } from './protocol';
import { RenderHost } from './render-host';
import { startEngineService } from './engine-service';
import { OutputSurfaces } from './surfaces';
import { createInProcessTransport } from './transport';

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
    }),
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

function setup(o: { sendCommand?: (cmd: EngineCommand) => void } = {}) {
  const { client, endpoint } = createInProcessTransport({
    log: { warn: () => {}, error: () => {} },
  });
  const e = stubEngine();
  const surfaces = new OutputSurfaces();
  const monitors: ReturnType<typeof fakeMonitor>[] = [];
  let hudTick: (() => void) | null = null;
  // The compiler host is down: the stage-1 apply ends as 'host-error' with one Host diagnostic.
  const compile = vi.fn(async (req: CompileRequest) => ({
    sketchPath: req.sketchPath,
    fragmentId: req.fragmentId,
    revision: req.revision,
    result: null,
    hostError: 'utility crashed',
    timing: { convertMs: 1, utilityRoundTripMs: 2, ipcRoundTripMs: 3 },
    wasmLoads: 1,
  }));
  const service = startEngineService({
    endpoint,
    host: new RenderHost({ gpu: undefined }),
    engine: e.engine,
    surfaces,
    compiler: { compile, restart: vi.fn(async () => {}) },
    sketch: undefined,
    stage3Open: false,
    setInterval: (cb) => void (hudTick = cb),
    sendCommand: o.sendCommand,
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
  return { client, service, surfaces, events, e, compile, monitors, hud: () => hudTick?.() };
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

  it('stage3.toggle flips the open state (engine-side truth) and emits it', async () => {
    const s = setup();
    s.client.send({ type: 'stage3.toggle' });
    s.client.send({ type: 'stage3.setOpen', open: true }); // already open: no event
    s.client.send({ type: 'stage3.toggle' });
    await tick();
    const open = s.events.filter((e) => e.type === 'stage3.open');
    expect(open.map((e) => (e as { open: boolean }).open)).toEqual([false, true, false]);
  });

  it('the stage-1 surface starts / stops the Engine', async () => {
    const s = setup();
    const canvas = {} as HTMLCanvasElement;
    const detach = s.surfaces.attach('stage1', canvas);
    expect(s.e.raw.init).toHaveBeenCalledWith(canvas);
    expect(s.e.raw.start).toHaveBeenCalled();
    detach();
    expect(s.e.raw.stop).toHaveBeenCalled();
  });

  it('function.apply: lane / field edits are queued while the stage-3 view is closed', async () => {
    const s = setup();
    const lane = await s.client.request('function.apply', {
      id: 'vfx.pointcloud.update',
      text: '//',
    });
    expect(lane).toEqual({
      id: 'vfx.pointcloud.update',
      revision: null,
      status: 'queued',
      diagnostics: null,
    });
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

  it('midi.slots fills the engine-side mirror the Engine reads', async () => {
    const s = setup();
    const slots = Array.from({ length: 16 }, (_, i) => i / 15);
    s.client.send({ type: 'midi.slots', slots });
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

  it('compiler.restart is answered after the compiler restarted', async () => {
    const s = setup();
    expect(await s.client.request('compiler.restart', {})).toEqual({ ok: true });
  });

  it('T421: monitor windows open / close by message or by themselves; the canvas is an output surface', async () => {
    const sent: EngineCommand[] = [];
    const s = setup({ sendCommand: (cmd) => sent.push(cmd) });
    const state = () =>
      s.events.filter((e) => e.type === 'monitor.state').at(-1) as Extract<
        EngineEvent,
        { type: 'monitor.state' }
      >;
    s.client.send({ type: 'monitor.setOpen', monitor: 'scene', open: true });
    s.client.send({ type: 'monitor.setOpen', monitor: 'scene', open: true }); // already open
    s.client.send({ type: 'monitor.setOpen', monitor: 'game', open: true });
    await tick();
    expect(s.monitors.map((m) => m.m.name)).toEqual(['scene', 'game']);
    expect(state().open).toEqual({ game: true, scene: true });
    expect(state().scene).toEqual({ post: true, scale: 0.5, divisor: 2 });
    expect(s.surfaces.get('sceneMonitor')).toBe(s.monitors[0]!.m.canvas);
    expect(s.surfaces.get('gameMonitor')).toBe(s.monitors[1]!.m.canvas);
    // scene monitor DOM input -> `scene.input` protocol messages (free camera, keys on its window)
    const sc = s.monitors[0]!;
    sc.win.fire('keydown', {
      key: 'w',
      target: null,
      preventDefault: () => {},
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
    });
    expect(sent).toEqual([{ type: 'scene.input', input: { kind: 'cameraKey', dolly: 0.15 } }]);
    // the window's own close button
    sc.onClosed();
    await tick();
    expect(state().open).toEqual({ game: true, scene: false });
    expect(s.surfaces.get('sceneMonitor')).toBeNull();
    expect(sc.win.listeners.get('keydown')?.size ?? 0).toBe(0);
    s.client.send({ type: 'monitor.setOpen', monitor: 'game', open: false });
    s.client.send({ type: 'scene.settings', settings: { post: false, scale: 0.25, divisor: 0 } });
    await tick();
    expect(s.monitors[1]!.close).toHaveBeenCalled();
    expect(state().open).toEqual({ game: false, scene: false });
    // divisor 0 is invalid: kept at 2
    expect(state().scene).toEqual({ post: false, scale: 0.25, divisor: 2 });
  });
});
