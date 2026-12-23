// G3-6: the VFX panel's file actions. A new module file is created from the template, its
// function appears in the function list and the stack gets it in one apply; Duplicate as… calls
// vfx.create once and moves the lane; Open file reveals the effect file.
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_VFX_MODULE_GLSL } from '@render-riff/features';
import { createFunctionRegistry } from '../editor/functions/registry';
import type { VfxCallReply, VfxCallRequest } from '../host/protocol';
import { syncVfxModuleFunctions } from '../editor/functions/app-functions';
import { vfxModuleFunctionId } from '../functions/function-table';
import {
  createCustomModule,
  duplicateVfxEffect,
  effectNameProblem,
  laneToRetarget,
  moduleNameProblem,
  revealEffectFile,
  writeEffectParams,
} from './effect-actions';
import { createVfxStackStore, type VfxStackIo } from './store';

function fakeSketch(files: Record<string, string>) {
  return {
    list: vi.fn(async (dir: string) =>
      Object.keys(files)
        .filter((p) => p.startsWith(`${dir}/`))
        .map((p) => p.slice(dir.length + 1))
        .sort(),
    ),
    load: vi.fn(async (dir: string, file?: string, fallback?: string) => {
      const p = `${dir}/${file}`;
      if (files[p] === undefined && fallback !== undefined) files[p] = fallback;
      return files[p] ?? '';
    }),
  };
}

describe('names', () => {
  it('effect names follow the API rule and must be new', () => {
    expect(effectNameProblem('sparks2', ['pointcloud'])).toBeNull();
    expect(effectNameProblem('2sparks', [])).not.toBeNull();
    expect(effectNameProblem('a-b', [])).not.toBeNull();
    expect(effectNameProblem('pointcloud', ['pointcloud'])).toMatch(/exists/);
  });
  it('module names must not name an existing file', () => {
    expect(moduleNameProblem('lift', ['other.glsl'])).toBeNull();
    expect(moduleNameProblem('lift', ['lift.glsl'])).toMatch(/exists/);
    expect(moduleNameProblem('bad name', [])).not.toBeNull();
  });
});

describe('createCustomModule', () => {
  it('creates vfx/<name>.glsl from the template, lists its function, adds it in one apply', async () => {
    const files: Record<string, string> = { 'vfx/pointcloud.vfx.json': '{}' };
    const sketch = fakeSketch(files);
    const registry = createFunctionRegistry();
    const add = vi.fn(async () => true);
    const r = await createCustomModule(
      {
        sketch,
        register: (f) => void syncVfxModuleFunctions(registry, [f]),
        add,
        discard: vi.fn(async () => {}),
      },
      'lift',
    );
    expect(r).toEqual({ ok: true, name: 'lift.glsl' });
    expect(files['vfx/lift.glsl']).toBe(DEFAULT_VFX_MODULE_GLSL);
    expect(registry.fns.map((f) => f.id)).toContain(vfxModuleFunctionId('lift.glsl'));
    expect(add).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledWith('lift.glsl');
  });

  it('refuses an existing file without touching it or the stack', async () => {
    const files: Record<string, string> = { 'vfx/lift.glsl': 'mine' };
    const sketch = fakeSketch(files);
    const add = vi.fn(async () => true);
    const register = vi.fn();
    const discard = vi.fn(async () => {});
    const r = await createCustomModule({ sketch, register, add, discard }, 'lift');
    expect(r.ok).toBe(false);
    expect(discard).not.toHaveBeenCalled();
    expect(files['vfx/lift.glsl']).toBe('mine');
    expect(sketch.load).not.toHaveBeenCalled();
    expect(register).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
  });

  // G-R2 (review-G-spec #5): a refused add leaves no orphan file, so the same name works again
  it.each([
    ['refused', async () => false],
    ['throws', async (): Promise<boolean> => Promise.reject(new Error('apply failed'))],
  ])(
    'the stack add %s: the new file is removed and not listed; the name can be used again',
    async (_, refuse) => {
      const files: Record<string, string> = {};
      const sketch = fakeSketch(files);
      const register = vi.fn();
      const discard = vi.fn(async (file: string) => {
        delete files[`vfx/${file}`];
      });
      const r = await createCustomModule({ sketch, register, add: vi.fn(refuse), discard }, 'lift');
      expect(r.ok).toBe(false);
      expect(discard).toHaveBeenCalledWith('lift.glsl');
      expect(files['vfx/lift.glsl']).toBeUndefined();
      expect(register).not.toHaveBeenCalled();
      const again = await createCustomModule(
        { sketch, register, add: vi.fn(async () => true), discard },
        'lift',
      );
      expect(again).toEqual({ ok: true, name: 'lift.glsl' });
      expect(register).toHaveBeenCalledWith('lift.glsl');
    },
  );
});

describe('duplicateVfxEffect', () => {
  const io = (reply: Awaited<ReturnType<VfxStackIo['call']>>) => ({
    call: vi.fn(async () => reply),
    send: vi.fn(() => true),
  });

  it('calls vfx.create once from the shown effect, moves the lane, shows the copy', async () => {
    const i = io({ ok: true, result: { name: 'sparks2', effect: {} } } as never);
    const s = createVfxStackStore(i);
    s.state = { ...s.state, name: 'sparks' };
    const retarget = vi.fn();
    const r = await duplicateVfxEffect(s, 'sparks2', retarget);
    expect(r).toEqual({ ok: true, name: 'sparks2' });
    expect(i.call).toHaveBeenCalledTimes(1);
    expect(i.call).toHaveBeenCalledWith({
      method: 'create',
      params: { name: 'sparks2', from: 'sparks' },
    });
    expect(retarget).toHaveBeenCalledWith('sparks', 'sparks2');
    expect(s.state.name).toBe('sparks2');
  });

  it('a refusal changes nothing and says why', async () => {
    const i = io({ ok: false, error: { code: 'invalid', message: 'sparks2 exists' } } as never);
    const s = createVfxStackStore(i);
    s.state = { ...s.state, name: 'sparks' };
    const retarget = vi.fn();
    const r = await duplicateVfxEffect(s, 'sparks2', retarget);
    expect(r).toEqual({ ok: false, reason: 'sparks2 exists' });
    expect(retarget).not.toHaveBeenCalled();
    expect(s.state.name).toBe('sparks');
  });
});

describe('revealEffectFile', () => {
  it('reveals vfx/<name>.vfx.json in the project', async () => {
    const reveal = vi.fn(async () => ({ ok: true as const, path: 'x' }));
    expect(await revealEffectFile(reveal, 'sparks')).toBeNull();
    expect(reveal).toHaveBeenCalledWith({ scope: 'project', path: 'vfx/sparks.vfx.json' });
    expect(await revealEffectFile(undefined, 'sparks')).not.toBeNull();
  });
});

describe('laneToRetarget', () => {
  const scene = {
    entities: [
      {
        id: 'a',
        name: 'A',
        components: [{ id: 'p1', type: 'particles', data: { lane: 'sparks' } }],
      },
      {
        id: 'b',
        name: 'B',
        components: [{ id: 'p2', type: 'particles', data: { lane: 'other' } }],
      },
    ],
  } as never;
  it('moves the one selected entity that runs the shown effect', () => {
    expect(laneToRetarget(scene, [{ kind: 'entity', id: 'a' }], 'sparks')).toEqual({
      id: 'a',
      path: ['components', 'p1', 'data', 'lane'],
    });
    expect(laneToRetarget(scene, [{ kind: 'entity', id: 'b' }], 'sparks')).toBeNull();
    expect(laneToRetarget(scene, [], 'sparks')).toBeNull();
  });
  it('the free particles: lane `free-particles` runs the effect freeParticles', () => {
    const free = {
      entities: [
        {
          id: 'f',
          name: 'F',
          components: [{ id: 'p1', type: 'particles', data: { lane: 'free-particles' } }],
        },
      ],
    } as never;
    expect(laneToRetarget(free, [{ kind: 'entity', id: 'f' }], 'freeParticles')).toEqual({
      id: 'f',
      path: ['components', 'p1', 'data', 'lane'],
    });
  });
});

describe('writeEffectParams (VI2)', () => {
  const effect = (params?: object) => ({
    emitter: [],
    initialize: [],
    update: [{ id: 'drag', module: 'Drag', ...(params ? { params } : {}) }],
    render: [],
  });
  const io = (get: object, apply: object = { status: 'applied', errors: [] }) =>
    vi.fn((req: VfxCallRequest) =>
      Promise.resolve({ ok: true, result: req.method === 'get' ? get : apply } as VfxCallReply),
    );

  it('sets the param in the module that has the id with one apply', async () => {
    const call = io({ status: 'ok', effect: effect({ k: 1 }) });
    expect(await writeEffectParams(call, 'fx', 'drag', { k: 3 }, 'k')).toBeNull();
    expect(call).toHaveBeenCalledTimes(2);
    expect(call.mock.calls[1]![0]).toEqual({
      method: 'apply',
      params: {
        name: 'fx',
        ops: [{ op: 'set', path: ['update', 'drag', 'params', 'k'], value: 3 }],
        label: 'Set drag.k',
      },
    });
  });

  it('VO1: the three params of a colour are one apply', async () => {
    const call = io({ status: 'ok', effect: effect({ r: 1 }) });
    const rgb = { r: 0.5, g: 2, b: 0 };
    expect(await writeEffectParams(call, 'fx', 'drag', rgb, 'rgb')).toBeNull();
    expect(call).toHaveBeenCalledTimes(2);
    expect(call.mock.calls[1]![0].params).toMatchObject({
      ops: Object.entries(rgb).map(([p, value]) => ({
        op: 'set',
        path: ['update', 'drag', 'params', p],
        value,
      })),
      label: 'Set drag.rgb',
    });
  });

  it('says why nothing was written: refused, bad file, no module, a bound param, no output', async () => {
    const failed = io({ status: 'ok', effect: effect() }, { status: 'failed', errors: ['no'] });
    expect(await writeEffectParams(failed, 'fx', 'drag', { k: 3 }, 'k')).toBe('no');
    expect(await writeEffectParams(io({ status: 'bad' }), 'fx', 'drag', { k: 3 }, 'k')).toMatch(
      /validate/,
    );
    const ok = io({ status: 'ok', effect: effect({ k: { bind: 'age01' } }) });
    expect(await writeEffectParams(ok, 'fx', 'gone', { k: 3 }, 'k')).toMatch(/no module/);
    expect(await writeEffectParams(ok, 'fx', 'drag', { k: 3 }, 'k')).toMatch(/bound/);
    expect(ok.mock.calls.every(([r]) => r.method === 'get')).toBe(true);
    const down = () => Promise.reject(new Error('link down'));
    expect(await writeEffectParams(down, 'fx', 'drag', { k: 3 }, 'k')).toBe('link down');
  });
});
