import { describe, expect, it, vi } from 'vitest';
import { isApiError } from '../../../../shared/api/protocol';
import type { GraphDescribe } from '../../host/protocol/graph-describe';
import { createApiHandlerRegistry } from 'app-mcp-bridge/window';
import { graphGet, graphGetCall, registerEditorGraphHandlers, type GraphGetHud } from './graph';

const tex = (name: string, o: Record<string, unknown> = {}) => ({
  kind: 'texture' as const,
  name,
  format: 'rgba16float',
  size: { scale: 1 },
  mips: 1 as const,
  usage: ['render', 'sampled'],
  scope: 'view' as const,
  external: false,
  ...o,
});
const view = (name: string, passes: string[], o: Record<string, unknown> = {}) => ({
  name,
  resolution: { width: 1920, height: 1080 },
  scale: 1,
  renderSize: { width: 1920, height: 1080 },
  queues: null,
  exclude: [] as string[],
  passes,
  ranLastFrame: true,
  divisor: 1,
  dynamic: false,
  ...o,
});
const graph = (): GraphDescribe => ({
  version: 1,
  queues: ['opaque', 'post'],
  resources: [
    tex('color'),
    tex('bloom', { size: { scale: 0.5 } }),
    { kind: 'buffer', name: 'lights', size: 64, usage: ['storage'], scope: 'global' },
  ],
  passes: [
    {
      name: 'geometry',
      queue: 'opaque',
      reads: [],
      writes: ['color'],
      views: null,
      enabled: true,
      failed: false,
    },
    {
      name: 'bloom',
      queue: 'post',
      reads: ['color'],
      writes: ['bloom'],
      views: null,
      enabled: true,
      failed: false,
      phases: ['compute', 'encode'],
      source: { functions: ['bloomFn'] },
    },
    {
      name: 'gizmo',
      queue: 'opaque',
      reads: [],
      writes: ['color'],
      views: ['scene'],
      enabled: true,
      failed: false,
      error: { phase: 'encode', message: 'boom', count: 3 },
    },
  ],
  views: [
    view('game', ['geometry', 'bloom'], {
      dynamic: true,
      activeScale: 0.75,
      active: { x: 0, y: 0, width: 1440, height: 810 },
    }),
    view('scene', ['geometry', 'gizmo'], {
      dynamic: true,
      activeScale: 0.5,
      active: { x: 0, y: 0, width: 960, height: 540 },
    }),
  ],
  issues: {
    errors: [],
    warnings: ['view game: pass bloom reads color before any pass writes it', 'something loose'],
  },
});
const hud: GraphGetHud = {
  panic: 'off',
  postFallback: false,
  timings: {
    source: 'gpu',
    passes: [
      { name: 'game/geometry', gpuMs: 1.5, cpuMs: 0.1 },
      { name: 'game/bloom', gpuMs: 0.5, cpuMs: 0.1 },
      { name: 'scene/geometry', gpuMs: 0.7, cpuMs: 0.1 },
      { name: 'compute/bloom', gpuMs: 0.25, cpuMs: 0.1 },
    ],
  },
};

describe('graphGet', () => {
  it('a pass of post/ says its point and priority and its files; other passes say null (AF1)', () => {
    const g = graph();
    const post = { point: 'final', priority: 20, state: 'waiting' as const, reason: 'compiling' };
    const source = {
      shaders: [{ language: 'glsl', path: 'post/rise.glsl' }],
      files: ['post/rise.post.json'],
    };
    Object.assign(g.passes[1]!, { post, source });
    const r = graphGet(g, hud, {});
    expect(r.passes[1]).toMatchObject({ post, source });
    expect(r.passes[0]!.post).toBeNull();
  });

  it('answers passes with per-view state and gpu means, compute time, errors and warnings', () => {
    const r = graphGet(graph(), hud, {});
    expect(r.version).toBe(1);
    expect(r.view).toBeNull();
    expect(r.gpu.source).toBe('gpu');
    expect(r.gpu.note).toContain('no total');
    expect(r.passes.map((p) => p.name)).toEqual(['geometry', 'bloom', 'gizmo']);
    const geo = r.passes[0]!;
    expect(geo.views.map((v) => [v.view, v.state, v.gpuMs])).toEqual([
      ['game', 'ran', 1.5],
      ['scene', 'ran', 0.7],
    ]);
    const bloom = r.passes[1]!;
    expect(bloom.computeGpuMs).toBe(0.25);
    expect(bloom.phases).toEqual(['compute', 'encode']);
    expect(bloom.warnings).toEqual(['game: reads color before any pass writes it']);
    expect(bloom.source).toEqual({ functions: ['bloomFn'] });
    expect(bloom.views.map((v) => [v.view, v.state])).toEqual([
      ['game', 'ran'],
      ['scene', 'not-run'],
    ]);
    const gizmo = r.passes[2]!;
    expect(gizmo.error).toEqual({ phase: 'encode', message: 'boom', count: 3 });
    expect(gizmo.views[0]!.state).toBe('not-targeted');
    expect(gizmo.views[0]!.reason).toContain('pass.views');
    expect(r.warnings).toEqual(['something loose']);
  });

  it('never scales the Scene view dynamically; the game view reports its active rect', () => {
    const r = graphGet(graph(), hud, {});
    const scene = r.views.find((v) => v.name === 'scene')!;
    expect(scene.dynamic).toBe('not-applicable');
    expect(scene.active).toBeUndefined();
    expect(scene.activeScale).toBeUndefined();
    const game = r.views.find((v) => v.name === 'game')!;
    expect(game.dynamic).toBe('on');
    expect(game.activeScale).toBe(0.75);
    expect(game.active).toEqual({ x: 0, y: 0, width: 1440, height: 810 });
  });

  it('resources: textures by default with spans by pass name and per-view sizes; buffers on request', () => {
    const r = graphGet(graph(), hud, {});
    expect(r.resources.map((x) => x.name)).toEqual(['color', 'bloom']);
    const bloom = r.resources[1]!;
    expect(bloom.size).toEqual({ scale: 0.5 });
    expect(bloom.span).toEqual({ from: 'bloom', to: 'bloom' });
    expect(bloom.views.find((v) => v.view === 'game')).toEqual({
      view: 'game',
      allocated: true,
      size: '960x540',
      active: '720x405',
    });
    const withBuf = graphGet(graph(), hud, { includeBuffers: true });
    const lights = withBuf.resources.find((x) => x.name === 'lights')!;
    expect(lights).toMatchObject({ kind: 'buffer', format: null, size: { bytes: 64 }, mips: null });
  });

  it('view narrows the cells, sizes and views; an unknown view is invalid', () => {
    const r = graphGet(graph(), hud, { view: 'game' });
    expect(r.view).toBe('game');
    expect(r.views.map((v) => v.name)).toEqual(['game']);
    expect(r.passes.every((p) => p.views.length === 1 && p.views[0]!.view === 'game')).toBe(true);
    expect(r.resources.every((x) => x.views.length === 1)).toBe(true);
    try {
      graphGet(graph(), hud, { view: 'nope' });
      expect.unreachable();
    } catch (e) {
      expect(isApiError(e) && e.apiError.code).toBe('invalid');
    }
  });

  it('no timestamp-query or no hud.tick: gpu source says so and every time is null', () => {
    const none = graphGet(graph(), { timings: { source: 'none', passes: [] } }, {});
    expect(none.gpu.source).toBe('none');
    expect(
      none.passes.every((p) => p.computeGpuMs === null && p.views.every((v) => v.gpuMs === null)),
    ).toBe(true);
    const noHud = graphGet(graph(), null, {});
    expect(noHud.gpu.source).toBeNull();
    expect(noHud.panic).toBeNull();
  });
});

describe('graphGetCall / handler', () => {
  it('asks the output once per call and answers', async () => {
    const describe = vi.fn(() => Promise.resolve(graph()));
    const reg = createApiHandlerRegistry('editor');
    registerEditorGraphHandlers(reg, { describe, hud: () => hud });
    const r = await graphGetCall({ describe, hud: () => hud }, {});
    expect(r.passes).toHaveLength(3);
    expect(describe).toHaveBeenCalledTimes(1);
  });

  it('refuses with noOutput when the output is gone or has no graph', async () => {
    for (const describe of [
      () => Promise.reject(new Error('engine connection reset')),
      () => Promise.resolve(null),
    ]) {
      try {
        await graphGetCall({ describe, hud: () => null }, {});
        expect.unreachable();
      } catch (e) {
        expect(isApiError(e) && e.apiError.code).toBe('noOutput');
      }
    }
  });

  it('validates params before asking the output', async () => {
    const describe = vi.fn(() => Promise.resolve(graph()));
    await expect(
      graphGetCall({ describe, hud: () => null }, { includeBuffers: 'yes' }),
    ).rejects.toMatchObject({
      apiError: { code: 'invalid' },
    });
    expect(describe).not.toHaveBeenCalled();
  });
});
