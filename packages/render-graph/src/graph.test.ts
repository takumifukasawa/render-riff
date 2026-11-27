import { describe, expect, it, vi } from 'vitest';
import { RenderGraph } from './graph';
import { frameSteps, type GraphPass, type PassContext } from './pass';
import { fakeDevice, fakeEncoder } from './testing/fake-gpu';
import type { View } from './view';

const frame = { time: 0, dt: 0, frameIndex: 0 };
const silent = { warn: () => {} };

function pass(name: string, queue: string, extra: Partial<GraphPass> = {}): GraphPass {
  return { name, queue, encode: () => {}, ...extra };
}

const names = (ps: readonly { name: string }[]) => ps.map((p) => p.name);

const game: View = { name: 'game', camera: null, resolution: { width: 1920, height: 1080 } };
const scene: View = {
  name: 'scene',
  camera: null,
  resolution: { width: 1920, height: 1080 },
  scale: 0.5,
  exclude: ['bloom'],
};

describe('pass order', () => {
  it('keeps declaration order within a queue and queue rank across queues', () => {
    const g = new RenderGraph();
    g.add(pass('tonemap', 'post'));
    g.add(pass('cube', 'opaque'));
    g.add(pass('bg', 'background'));
    g.add(pass('bloom', 'post', {}), { before: 'tonemap' });
    g.add(pass('particles', 'transparent'));
    g.add(pass('cube2', 'opaque'));
    expect(names(g.passes())).toEqual(['cube', 'cube2', 'bg', 'particles', 'bloom', 'tonemap']);
  });

  it('removing or disabling a pass never reorders the rest', () => {
    const g = new RenderGraph();
    for (const [n, q] of [
      ['a', 'opaque'],
      ['b', 'background'],
      ['c', 'transparent'],
      ['d', 'post'],
    ] as const)
      g.add(pass(n, q));
    g.setEnabled('b', false);
    expect(names(g.plan(game))).toEqual(['a', 'c', 'd']);
    g.setEnabled('b', true);
    expect(names(g.plan(game))).toEqual(['a', 'b', 'c', 'd']);
    g.remove('c');
    expect(names(g.passes())).toEqual(['a', 'b', 'd']);
  });

  it('rejects an explicit position that breaks queue order', () => {
    const g = new RenderGraph();
    g.add(pass('a', 'opaque'));
    g.add(pass('p', 'post'));
    expect(() => g.add(pass('x', 'post'), { before: 'a' })).toThrow(/cannot go before a/);
    expect(() => g.add(pass('y', 'opaque'), { after: 'p' })).toThrow(/cannot go after p/);
    g.add(pass('a0', 'opaque'), { before: 'a' });
    expect(names(g.passes())).toEqual(['a0', 'a', 'p']);
  });

  it('rejects unknown queues and duplicate names; custom queue lists work', () => {
    const g = new RenderGraph();
    expect(() => g.add(pass('a', 'gbuffer'))).toThrow(/unknown queue gbuffer/);
    g.add(pass('a', 'opaque'));
    expect(() => g.add(pass('a', 'opaque'))).toThrow(/duplicate pass/);
    const h = new RenderGraph({ queues: ['gbuffer', 'lighting', 'post'] });
    h.add(pass('l', 'lighting'));
    h.add(pass('g', 'gbuffer'));
    expect(names(h.passes())).toEqual(['g', 'l']);
  });
});

describe('views', () => {
  it('select passes by queue, exclude and per-pass views', () => {
    const g = new RenderGraph();
    g.add(pass('cube', 'opaque'));
    g.add(pass('gizmo', 'overlay', { views: ['scene'] }));
    g.add(pass('bloom', 'post'));
    g.add(pass('hud', 'hud'));
    expect(names(g.plan(game))).toEqual(['cube', 'bloom', 'hud']);
    expect(names(g.plan(scene))).toEqual(['cube', 'gizmo', 'hud']);
    expect(names(g.plan({ name: 'x', queues: ['opaque', 'hud'] }))).toEqual(['cube', 'hud']);
  });

  it('executes every given view with its own render size and resources', () => {
    const device = fakeDevice();
    const g = new RenderGraph({ device });
    g.declare({ kind: 'texture', name: 'scene' });
    g.declare({ kind: 'texture', name: 'depth', format: 'depth32float' });
    const seen: string[] = [];
    g.add(
      pass('draw', 'opaque', {
        writes: ['scene', 'depth'],
        encode: (_e, ctx: PassContext) => {
          const t = ctx.resources.texture('scene');
          seen.push(`${ctx.view.name} ${t.width}x${t.height} ${t.format}`);
        },
      }),
    );
    g.execute(fakeEncoder(), [game, scene], frame);
    expect(seen).toEqual(['game 1920x1080 rgba16float', 'scene 960x540 rgba16float']);
    expect(g.handle('scene', 'depth')).toMatchObject({ width: 960, format: 'depth32float' });
    // a frame with only the game view (scene at half rate) keeps the scene's targets
    g.execute(fakeEncoder(), [game], frame);
    expect(g.handle('scene', 'scene')).toBeDefined();
    g.releaseView('scene');
    expect(g.handle('scene', 'scene')).toBeUndefined();
  });

  it('rejects duplicate view names', () => {
    const g = new RenderGraph({ device: fakeDevice() });
    expect(() => g.execute(fakeEncoder(), [game, game], frame)).toThrow(/duplicate view/);
  });
});

describe('execute', () => {
  it('runs prepareFrame once, prepare+encode per view, afterSubmit once', () => {
    const device = fakeDevice();
    const g = new RenderGraph({ device });
    const calls: string[] = [];
    g.add({
      name: 'a',
      queue: 'opaque',
      prepareFrame: () => calls.push('frame a'),
      prepare: (c) => calls.push(`prepare a ${c.view.name}`),
      encode: (_e, c) => calls.push(`encode a ${c.view.name}`),
      afterSubmit: () => calls.push('after a'),
    });
    g.add({
      name: 'b',
      queue: 'post',
      prepare: (c) => calls.push(`prepare b ${c.view.name}`),
      encode: (_e, c) => calls.push(`encode b ${c.view.name}`),
    });
    g.runFrame([game, { ...scene, exclude: ['b'] }], frame);
    expect(calls).toEqual([
      'frame a',
      'prepare a game',
      'prepare b game',
      'encode a game',
      'encode b game',
      'prepare a scene',
      'encode a scene',
      'after a',
    ]);
  });

  it('records the compute node once per frame, before any view draws, per fixed step', () => {
    const device = fakeDevice();
    const g = new RenderGraph({ device });
    const calls: string[] = [];
    g.add({
      name: 'sim',
      queue: 'transparent',
      compute: (_e, f) => {
        const { steps, fixedDt } = frameSteps(f);
        for (let i = 0; i < steps; i++) calls.push(`dispatch ${fixedDt.toFixed(4)}`);
      },
      encode: (_e, c) => calls.push(`draw ${c.view.name}`),
    });
    g.add({ name: 'only-draw', queue: 'post', encode: () => calls.push('draw only') });
    const f = { time: 0, dt: 2 / 120, frameIndex: 0, steps: 2, fixedDt: 1 / 120 };
    const enc = fakeEncoder();
    g.execute(enc, [game, { ...scene, exclude: ['only-draw'] }], f);
    // two dispatches (not one with the summed dt), then every view draws the same state
    expect(calls).toEqual([
      'dispatch 0.0083',
      'dispatch 0.0083',
      'draw game',
      'draw only',
      'draw scene',
    ]);
    calls.length = 0;
    g.execute(enc, [game], { ...f, steps: 0 });
    expect(calls).toEqual(['draw game', 'draw only']); // no step: nothing simulates, draws go on
    // a frame without host steps counts as one step of dt
    calls.length = 0;
    g.execute(enc, [game], { time: 0, dt: 0.01, frameIndex: 1 });
    expect(calls[0]).toBe('dispatch 0.0100');
  });

  it('a compute node that throws is disabled, its draw skipped, the rest runs', () => {
    const device = fakeDevice();
    const g = new RenderGraph({ device, log: silent });
    const calls: string[] = [];
    g.add({
      name: 'bad',
      queue: 'opaque',
      compute: () => {
        throw new Error('boom');
      },
      encode: () => calls.push('draw bad'),
    });
    g.add(pass('ok', 'post', { encode: () => calls.push('draw ok') }));
    g.execute(fakeEncoder(), [game], frame);
    expect(calls).toEqual(['draw ok']);
    expect(g.errors()[0]).toMatchObject({ pass: 'bad', phase: 'compute', disabled: true });
  });

  it('rebind (device recovery): keeps declarations and passes, drops handles and failure state', () => {
    const d1 = fakeDevice();
    const g = new RenderGraph({ device: d1, log: silent });
    g.declare({ kind: 'texture', name: 'scene' });
    let boom = true;
    const seen: GPUDevice[] = [];
    g.add(
      pass('a', 'opaque', {
        writes: ['scene'],
        encode: (_e, c) => {
          seen.push(c.device);
          if (boom) throw new Error('boom');
        },
      }),
    );
    g.execute(fakeEncoder(), [game], frame);
    expect(g.errors()[0]).toMatchObject({ pass: 'a', disabled: true });
    expect(g.handle('game', 'scene')).toBeDefined();
    const d2 = fakeDevice();
    g.rebind(d2);
    expect(g.errors()).toEqual([]); // another try on the new device
    expect(g.handle('game', 'scene')).toBeUndefined();
    expect(names(g.passes())).toEqual(['a']);
    expect(g.resource('scene')).toBeDefined();
    boom = false;
    g.execute(fakeEncoder(), [game], frame);
    expect(seen.at(-1)).toBe(d2);
    expect(g.errors()).toEqual([]);
  });

  it('hands out only declared resources', () => {
    const g = new RenderGraph({ device: fakeDevice(), log: silent });
    g.declare({ kind: 'texture', name: 'scene' });
    g.declare({ kind: 'texture', name: 'other' });
    g.add(
      pass('a', 'opaque', {
        writes: ['scene'],
        encode: (_e, c) => void c.resources.texture('other'),
      }),
    );
    g.execute(fakeEncoder(), [game], frame);
    expect(g.errors()[0]).toMatchObject({ pass: 'a', phase: 'encode', disabled: true });
    expect(g.errors()[0]!.message).toMatch(/did not declare other/);
  });

  it('throws on undeclared resources before running anything', () => {
    const g = new RenderGraph({ device: fakeDevice() });
    g.add(pass('a', 'opaque', { writes: ['nope'] }));
    expect(g.validate().errors).toEqual(['pass a uses undeclared resource nope']);
    expect(() => g.execute(fakeEncoder(), [game], frame)).toThrow(/undeclared resource nope/);
  });

  it('isolates failures: prepare skips one frame, encode disables until reset', () => {
    const onError = vi.fn();
    const g = new RenderGraph({ device: fakeDevice(), onError, log: silent });
    let failPrepare = true;
    let failEncode = false;
    const encoded: string[] = [];
    g.add({
      name: 'p',
      queue: 'opaque',
      prepare: () => {
        if (failPrepare) throw new Error('boom');
      },
      encode: () => encoded.push('p'),
    });
    g.add({
      name: 'e',
      queue: 'post',
      encode: () => {
        if (failEncode) throw new Error('bad');
        encoded.push('e');
      },
    });
    g.execute(fakeEncoder(), [game], frame);
    expect(encoded).toEqual(['e']);
    failPrepare = false;
    failEncode = true;
    g.execute(fakeEncoder(), [game], frame);
    expect(encoded).toEqual(['e', 'p']);
    expect(g.errors()).toEqual([expect.objectContaining({ pass: 'e', disabled: true })]);
    expect(names(g.plan(game))).toEqual(['p']);
    failEncode = false;
    g.reset('e');
    g.execute(fakeEncoder(), [game], frame);
    expect(encoded).toEqual(['e', 'p', 'p', 'e']);
    expect(onError).toHaveBeenCalledTimes(2);
  });

  it('requires external textures from the view', () => {
    const device = fakeDevice();
    const g = new RenderGraph({ device, log: silent });
    g.declare({ kind: 'texture', name: 'canvas', external: true });
    g.add(pass('blit', 'hud', { writes: ['canvas'] }));
    expect(() => g.execute(fakeEncoder(), [game], frame)).toThrow(/external texture canvas/);
    const canvas = device.createTexture({
      label: 'canvas',
      size: { width: 800, height: 450 },
      format: 'bgra8unorm',
      usage: 0x10,
    });
    g.execute(fakeEncoder(), [{ ...game, external: { canvas } }], frame);
    expect(g.handle('game', 'canvas')).toMatchObject({ width: 800, format: 'bgra8unorm' });
  });
});

describe('validate', () => {
  it('warns about reads with no earlier writer in a view', () => {
    const g = new RenderGraph();
    g.declare({ kind: 'texture', name: 'scene' });
    g.declare({ kind: 'texture', name: 'bloom', mips: 'full' });
    g.add(pass('bloom', 'post', { reads: ['scene'], writes: ['bloom'] }));
    g.add(pass('draw', 'opaque', { writes: ['scene'] }));
    g.add(pass('tonemap', 'post', { reads: ['scene', 'bloom'] }));
    expect(g.validate([game]).warnings).toEqual([]);
    expect(g.validate([scene]).warnings).toEqual([
      'view scene: pass tonemap reads bloom before any pass writes it',
    ]);
  });
});

describe('toJSON', () => {
  it('exports passes, resources and views as plain data', () => {
    const g = new RenderGraph();
    g.declare({ kind: 'texture', name: 'scene' });
    g.declare({ kind: 'texture', name: 'depth', format: 'depth32float', usage: ['render'] });
    g.declare({ kind: 'buffer', name: 'camera', size: 256, usage: ['uniform', 'copy-dst'] });
    g.add(pass('draw', 'opaque', { reads: ['camera'], writes: ['scene', 'depth'] }));
    g.add(pass('bloom', 'post', { reads: ['scene'], writes: ['scene'] }));
    g.setEnabled('bloom', false);
    const json = g.toJSON([game, scene]);
    expect(JSON.parse(JSON.stringify(json))).toEqual(json);
    expect(json.resources[1]).toEqual({
      kind: 'texture',
      name: 'depth',
      format: 'depth32float',
      size: { scale: 1 },
      mips: 1,
      usage: ['render', 'copy-src'],
      scope: 'view',
      external: false,
    });
    expect(json.passes.map((p) => [p.name, p.queue, p.enabled])).toEqual([
      ['draw', 'opaque', true],
      ['bloom', 'post', false],
    ]);
    expect(json.views[1]).toMatchObject({
      name: 'scene',
      scale: 0.5,
      renderSize: { width: 960, height: 540 },
      passes: ['draw'],
    });
  });
});
