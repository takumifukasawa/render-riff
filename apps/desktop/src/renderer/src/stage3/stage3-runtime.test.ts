// FR1: opening / closing the stage-3 view and the Engine's pause, on the real runtime with a render
// host that has no GPU.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Scene } from '@render-riff/scene';
import { removeLaneVfxLayer } from '@render-riff/vfx';
import { createRenderHost } from '../host/render-host';
import { createEngine, type Engine, type EngineOptions } from '../engine/engine';
import type { SketchApi } from '../../../shared/preload-api';
import { createStage3Runtime, type Stage3RuntimeDeps } from './stage3-runtime';
import { resetActiveField } from './field/active-field';
import { activeVfxLayer, resetActiveVfxLayer } from './vfx/active-layer';

afterEach(() => {
  resetActiveVfxLayer();
  resetActiveField();
  vi.restoreAllMocks();
});

function deps(o: Partial<Stage3RuntimeDeps> = {}) {
  const engine = { freePaused: false } as Engine;
  const midi = new Set<unknown>();
  const d: Stage3RuntimeDeps = {
    canvas: { width: 16, height: 9 } as HTMLCanvasElement,
    host: createRenderHost({ gpu: undefined }),
    engine,
    compile: null,
    sketch: undefined,
    midiSlots: () => new Float32Array(16),
    onMidiSlots: (cb) => {
      midi.add(cb);
      return () => void midi.delete(cb);
    },
    onDiagnostics: () => {},
    ...o,
  };
  return { d, engine, midi };
}
const sceneWith = (ids: string[]) => ({
  scene: {
    version: 8,
    entities: ids.map((id) => ({
      id,
      name: id,
      parent: null,
      transform: { t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] },
      components: [
        {
          id: 'c',
          type: 'particles',
          data: { lane: 'free-particles', enabled: true, throttle: 0.5 },
        },
      ],
    })),
  } as unknown as Scene,
  runtime: { version: 8, entities: [] } as unknown as Scene,
  revision: 1,
  source: 'editor',
});

describe('the Engine rests exactly while the stage-3 view is open', () => {
  it('a creation that throws leaves the Engine running and nothing behind', () => {
    const { d, engine, midi } = deps();
    const failing = {
      ...d,
      capture: {
        onStatus: () => {
          throw new Error('no capture');
        },
      },
    };
    expect(() => createStage3Runtime(failing)).toThrow('no capture');
    expect(engine.freePaused).toBe(false);
    expect(midi.size).toBe(0);
    // the same host opens the view afterwards (no pass or view of the failed one is left)
    const r = createStage3Runtime(d);
    expect(engine.freePaused).toBe(true);
    r.dispose();
    expect(engine.freePaused).toBe(false);
  });

  it('S1H: the stage-1 view rests with the runtime, not with the attempt to open it', () => {
    const { d } = deps();
    const engine = createEngine({
      initialLane: { effect: { def: { capacity: 1 } }, post: null },
      host: d.host,
    } as unknown as EngineOptions);
    const resting = () => engine.view.resting?.();
    const status = () => {
      throw new Error('no capture');
    };
    const failing = { ...d, engine, capture: { onStatus: status } };
    expect(() => createStage3Runtime(failing)).toThrow('no capture');
    expect(resting()).toBe(false);
    const r = createStage3Runtime({ ...d, engine });
    expect(resting()).toBe(true);
    r.dispose();
    expect(resting()).toBe(false);
  });

  it('a step of dispose that throws stops neither the Engine nor the other steps', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { d, engine } = deps();
    const r = createStage3Runtime({
      ...d,
      onMidiSlots: () => () => {
        throw new Error('gone');
      },
    });
    r.dispose();
    expect(engine.freePaused).toBe(false);
    expect(error).toHaveBeenCalledTimes(1);
    createStage3Runtime(d).dispose(); // the host has none of its passes left
  });
});

it('an entity id that collides with the world params of the free particles: the view opens', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { d } = deps({ scene: () => sceneWith(['free-particles.world', 'other']) });
  const r = createStage3Runtime(d);
  expect(r.snapshot().lanes.map((l) => [l.id, l.throttle])).toEqual([
    ['free-particles.world', 0.5],
    ['other', 0.5],
  ]);
  expect(r.readParam('vfx.free-particles.world.scale')).toBeTypeOf('number');
  expect(r.readParam('vfx.other.throttle')).toBe(0.5);
  expect(warn.mock.calls.flat().join('\n')).toContain('vfx.free-particles.world.* are reserved');
  r.dispose();
});

it('M2e: Play restarts a view whose scene no longer has the PointCloud lane it opened with', () => {
  const { d } = deps(); // no scene yet: the built-in lanes
  const r = createStage3Runtime(d);
  expect(removeLaneVfxLayer(activeVfxLayer()!, 'pointcloud')).toBe(true);
  expect(() => r.restart()).not.toThrow();
  r.dispose();
});

describe('RX1 pendingShaders', () => {
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const sketchOf = (load: SketchApi['load']): SketchApi => ({
    list: async () => [],
    load,
    functionFiles: async () => ({}),
    save: async () => {},
    replace: async () => ({ ok: true }),
    onExternalChange: () => () => {},
    watchFolder: () => () => {},
  });

  it('names the files being read, and an effect no frame has asked for yet', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const sketch = sketchOf(async (_name, _file, fallback) => {
      await gate;
      if (fallback === undefined) throw new Error('ENOENT');
      return fallback;
    });
    const src = sceneWith(['a']);
    const { d } = deps({ sketch, scene: () => src });
    const r = createStage3Runtime(d);
    expect(r.pendingShaders()).toEqual(['the effect files of the built-in lanes', 'fieldUpdate']);
    open();
    await tick();
    await tick();
    expect(r.pendingShaders()).toEqual([]);
    src.scene.entities[0]!.components[0]!.data = { lane: 'mine', enabled: true };
    expect(r.pendingShaders()).toEqual(['effect mine']);
    r.dispose();
  });

  it('with a compiler, fieldUpdate is pending until the field runs on a device', async () => {
    const compile = vi.fn();
    const { d } = deps({ compile });
    const r = createStage3Runtime(d);
    await tick();
    expect(compile).not.toHaveBeenCalled();
    expect(r.pendingShaders()).toEqual(['fieldUpdate']);
    r.dispose();
  });
});
