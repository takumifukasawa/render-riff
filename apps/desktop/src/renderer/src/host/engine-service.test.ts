import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CompileRequest } from '../../../shared/compiler-protocol';
import type { Engine, EngineStatus } from '../engine/engine';
import { resetActiveField } from '../stage3/field/active-field';
import { resetActiveVfxLayer } from '../stage3/vfx/active-layer';
import type { EngineEvent } from './protocol';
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

function setup() {
  const { client, endpoint } = createInProcessTransport({
    log: { warn: () => {}, error: () => {} },
  });
  const e = stubEngine();
  const surfaces = new OutputSurfaces();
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
  });
  const events: EngineEvent[] = [];
  for (const t of ['engine.status', 'hud.tick', 'stage3.open', 'function.diagnostics'] as const)
    client.on(t, (ev) => events.push(ev));
  return { client, service, surfaces, events, e, compile, hud: () => hudTick?.() };
}

describe('engine service (engine side of the protocol)', () => {
  it('announces status and the stage-3 open state; status changes become events', async () => {
    const s = setup();
    await tick();
    expect(s.events.map((e) => e.type)).toEqual(['engine.status', 'stage3.open']);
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
});
