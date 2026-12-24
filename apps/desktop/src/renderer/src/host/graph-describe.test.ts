import { describe, expect, it, vi } from 'vitest';
import * as rg from '@render-riff/render-graph';
import { fakeFrames, fakeGpu } from '../engine/testing/fake-gpu';
import {
  acquireDeviceRenderHost,
  addClientRenderHost,
  addPassRenderHost,
  addViewRenderHost,
  createRenderHost,
  disposeRenderHost,
  graphJSONRenderHost,
  setDynamicResolutionRenderHost,
  statsRenderHost,
  type HostView,
} from './render-host';
import {
  describeGraphRenderHost,
  graphDescribeOf,
  postPassGraphInfo,
  passSkipReason,
  type HostGraphJSON,
} from './graph-describe';
import { HOST_QUEUES } from './host-graph';
import type { PostPassesStats, PostPassInfo } from './post-passes';
import type { GraphDescribe } from './protocol/graph-describe';

vi.mock('@render-riff/render-graph', async (orig) => {
  const m = await orig<typeof import('@render-riff/render-graph')>();
  return { ...m, graphToJSON: vi.fn(m.graphToJSON) };
});

// the protocol DTO and the renderer type are the same shape but `passes[].source` (C4: the protocol
// imports no renderer type; C5: the DTO tags shader files with their language)
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type NoSource<J extends { passes: unknown[] }> = Omit<J, 'passes'> & {
  passes: Array<Omit<J['passes'][number], 'source'>>;
};
const sameShape: Same<NoSource<HostGraphJSON>, NoSource<GraphDescribe>> = true;
void sameShape;

const quietLog = { log: () => {}, warn: () => {}, error: () => {} };

async function setup() {
  const g = fakeGpu();
  const f = fakeFrames();
  const host = createRenderHost({
    gpu: g.gpu,
    requestFrame: f.requestFrame,
    cancelFrame: f.cancelFrame,
    log: quietLog,
  });
  const before = describeGraphRenderHost(host);
  await acquireDeviceRenderHost(host);
  addClientRenderHost(host, { frame: () => {} });
  const tex = g.context.getCurrentTexture() as unknown as GPUTexture;
  const view = (name: string, o: Partial<HostView> = {}): HostView => ({
    name,
    canvasSize: () => ({ width: 320, height: 200 }),
    output: () => tex,
    camera: () => null,
    ...o,
  });
  return { f, host, before, view };
}

const viewOf = (j: HostGraphJSON, name: string) => j.views.find((v) => v.name === name)!;

describe('describeGraphRenderHost (F3-2)', () => {
  it('is null before the device; a registered view that never ran is a normal entry with no passes', async () => {
    const { f, host, before, view } = await setup();
    expect(before).toBeNull();
    addViewRenderHost(host, view('game', { dynamicResolution: true }));
    addViewRenderHost(host, view('idle', { output: () => null, divisor: 3 }));
    setDynamicResolutionRenderHost(host, true);
    f.tick();
    const j = describeGraphRenderHost(host)!;
    expect(j.views.map((v) => v.name)).toEqual(['game', 'idle']);
    expect(viewOf(j, 'idle')).toEqual({
      name: 'idle',
      resolution: { width: 1920, height: 1080 },
      scale: 1,
      renderSize: { width: 1920, height: 1080 },
      queues: null,
      exclude: [],
      passes: [],
      activeScale: 1,
      active: { x: 0, y: 0, width: 1920, height: 1080 },
      ranLastFrame: false,
      divisor: 3,
      dynamic: false,
    });
    expect(viewOf(j, 'game')).toMatchObject({
      ranLastFrame: true,
      divisor: 1,
      dynamic: true,
      renderSize: { width: 1920, height: 1080 },
    });
    expect(j.issues).toBeDefined();
  });

  it('keeps the last run of a view that skipped this frame (ranLastFrame false)', async () => {
    const { f, host, view } = await setup();
    let out = true;
    const base = view('game');
    addViewRenderHost(host, view('game'));
    addViewRenderHost(host, view('scene', { output: () => (out ? base.output() : null) }));
    f.tick();
    out = false;
    f.tick();
    // graphJSONRenderHost keeps its meaning: the views of the last frame only
    expect(graphJSONRenderHost(host)!.views.map((v) => v.name)).toEqual(['game']);
    const s = viewOf(describeGraphRenderHost(host)!, 'scene');
    expect(s).toMatchObject({ ranLastFrame: false });
    expect(s.passes.length).toBeGreaterThan(0);
  });

  it('M1: a divisor-2 view counts as ran on the frame it skipped (no flicker); a stalled view does not', async () => {
    const { f, host, view } = await setup();
    let out = true;
    const base = view('game');
    addViewRenderHost(host, view('game'));
    addViewRenderHost(
      host,
      view('scene', { divisor: 2, output: () => (out ? base.output() : null) }),
    );
    const seen: boolean[] = [];
    for (let i = 0; i < 6; i++) {
      f.tick();
      seen.push(viewOf(describeGraphRenderHost(host)!, 'scene').ranLastFrame);
    }
    expect(seen.slice(1)).toEqual([true, true, true, true, true]);
    out = false;
    for (let i = 0; i < 3; i++) f.tick();
    expect(viewOf(describeGraphRenderHost(host)!, 'scene').ranLastFrame).toBe(false);
  });

  it('gives the reason per view for every pass the view does not run', async () => {
    const { f, host, view } = await setup();
    const pass = (name: string, o: Partial<rg.GraphPass> = {}): rg.GraphPass => ({
      name,
      queue: 'opaque',
      writes: ['scene'],
      encode: () => {},
      ...o,
    });
    addPassRenderHost(host, pass('only-scene', { views: ['scene'] }));
    addPassRenderHost(host, pass('hidden'));
    addPassRenderHost(host, pass('switched-off'));
    addPassRenderHost(
      host,
      pass('broken', {
        encode: () => {
          throw new Error('boom');
        },
      }),
    );
    addViewRenderHost(host, view('game'));
    addViewRenderHost(
      host,
      view('scene', { exclude: ['hidden'], queues: HOST_QUEUES.filter((q) => q !== 'post') }),
    );
    rg.setGraphPassEnabled(host.graph_!, 'switched-off', false);
    f.tick();
    const j = describeGraphRenderHost(host)!;
    const game = viewOf(j, 'game');
    const scene = viewOf(j, 'scene');
    const skipped = (v: typeof game) =>
      Object.fromEntries(
        j.passes.flatMap((p) => {
          const r = passSkipReason(p, v);
          return r ? [[p.name, r]] : [];
        }),
      ) as Record<string, string>;
    const gs = skipped(game);
    const ss = skipped(scene);
    expect(gs).toMatchObject({
      'only-scene': 'not-in-view',
      'switched-off': 'off',
      broken: 'failed',
    });
    expect(gs['hidden']).toBeUndefined();
    expect(ss).toMatchObject({ hidden: 'exclude', 'switched-off': 'off' });
    expect(ss['only-scene']).toBeUndefined();
    const postPass = j.passes.find((p) => p.queue === 'post')!.name;
    expect(ss[postPass]).toBe('queue-off');
    // the host's encode swap shows as exclude
    expect(gs['encode-raw']).toBe('exclude');
    // reasons agree with the passes each view ran
    for (const [v, sk] of [
      [game, gs],
      [scene, ss],
    ] as const)
      for (const p of j.passes) expect(v.passes.includes(p.name)).toBe(!sk[p.name]);
    expect(j.passes.find((p) => p.name === 'broken')!.error?.phase).toBe('encode');
  });

  it('passSkipReason checks failed, off, views, queues, exclude in that order', () => {
    const p = { name: 'a', queue: 'post', views: ['x'], enabled: false, failed: true };
    const v = { name: 'y', queues: ['opaque'], exclude: ['a'] };
    expect(passSkipReason(p, v)).toBe('failed');
    expect(passSkipReason({ ...p, failed: false }, v)).toBe('off');
    expect(passSkipReason({ ...p, failed: false, enabled: true }, v)).toBe('not-in-view');
    expect(passSkipReason({ ...p, failed: false, enabled: true, views: null }, v)).toBe(
      'queue-off',
    );
    expect(
      passSkipReason({ ...p, failed: false, enabled: true, views: null }, { ...v, queues: null }),
    ).toBe('exclude');
    expect(
      passSkipReason(
        { ...p, failed: false, enabled: true, views: null },
        { ...v, queues: null, exclude: [] },
      ),
    ).toBeNull();
  });

  it('adds the source per pass: the pass own + the app WGSL + the user functions', async () => {
    const { f, host, view } = await setup();
    addPassRenderHost(host, {
      name: 'scene-meshes',
      queue: 'opaque',
      writes: ['scene'],
      source: { wgsl: ['own.wgsl'] },
      encode: () => {},
    });
    addViewRenderHost(host, view('game'));
    f.tick();
    const j = describeGraphRenderHost(host, {
      functionsOf: (p) => (p === 'scene-meshes' ? ['fn-a'] : []),
    })!;
    const src = j.passes.find((p) => p.name === 'scene-meshes')!.source!;
    expect(src.wgsl![0]).toBe('own.wgsl');
    expect(src.wgsl!.length).toBeGreaterThan(1);
    expect(src.functions).toEqual(['fn-a']);
    // the protocol reply: the same files tagged with their language
    const dto = graphDescribeOf(j).passes.find((p) => p.name === 'scene-meshes')!.source!;
    expect(dto.shaders!.map((x) => x.path)).toEqual(src.wgsl);
    expect(new Set(dto.shaders!.map((x) => x.language))).toEqual(new Set(['wgsl']));
    expect(dto.functions).toEqual(['fn-a']);
    expect(graphDescribeOf(j).passes.filter((p) => !p.source).length).toBe(
      j.passes.filter((p) => !p.source).length,
    );
  });

  it('a removed view leaves no last view behind (no canvas texture kept)', async () => {
    const { f, host, view } = await setup();
    addViewRenderHost(host, view('game'));
    const removeScene = addViewRenderHost(host, view('scene'));
    f.tick();
    expect([...host.lastViewByName.keys()]).toEqual(['game', 'scene']);
    removeScene();
    expect([...host.lastViewByName.keys()]).toEqual(['game']);
    expect(describeGraphRenderHost(host)!.views.map((v) => v.name)).toEqual(['game']);
    disposeRenderHost(host);
    expect(host.lastViewByName.size).toBe(0);
  });

  it('per frame: one Map.set per ran view, no JSON built, the HUD stats unchanged', async () => {
    const { f, host, view } = await setup();
    addViewRenderHost(host, view('game'));
    addViewRenderHost(host, view('scene'));
    addViewRenderHost(host, view('idle', { output: () => null }));
    const toJSON = vi.mocked(rg.graphToJSON);
    toJSON.mockClear();
    const set = vi.spyOn(host.lastViewByName, 'set');
    for (let i = 0; i < 5; i++) f.tick();
    expect(set).toHaveBeenCalledTimes(10);
    expect(toJSON).not.toHaveBeenCalled();
    expect(Object.keys(statsRenderHost(host)).sort()).toEqual(
      [
        'ticks',
        'rendered',
        'skipped',
        'steps',
        'droppedSteps',
        'divisor',
        'fixedDt',
        'render',
        'recovery',
        'panic',
        'postFallback',
        'failedPasses',
        'skippedPasses',
        'viewFrames',
        'timings',
        'time',
      ].sort(),
    );
    describeGraphRenderHost(host);
    expect(toJSON).toHaveBeenCalledTimes(1);
  });
});

describe('the passes of post/ (G5P7)', () => {
  const pass = (id: string, over: Partial<PostPassInfo> = {}): PostPassInfo => ({
    id,
    file: { version: 1, id, shader: `${id}.glsl`, point: 'final' },
    declaration: null,
    point: 'final',
    priority: 0,
    on: false,
    values: { enabled: true, mix: 1 },
    problems: [],
    ...over,
  });
  const slot = (
    name: string,
    state: PostPassesStats['files'][number]['state'],
    revision: number | null = null,
  ) => ({ file: `${name}.glsl`, id: `post.${name}`, revision, state });

  it('say where they are and why one does not run', () => {
    const info = postPassGraphInfo({
      passes: [
        pass('on', { on: true, point: 'beforeBloom', priority: 3 }),
        pass('off', { values: { enabled: false, mix: 1 } }),
        pass('loading'),
        pass('retry'),
        pass('nofile'),
        pass('broken'),
        pass('fifth', { problems: ['the pass does not run: 4 passes read prev already'] }),
        pass('unparsed', { file: null, point: null }),
      ],
      files: [
        slot('on', 'done', 1),
        slot('off', 'done', 1),
        slot('loading', 'loading'),
        slot('retry', 'wait'),
        slot('nofile', 'missing'),
        slot('broken', 'done'),
        slot('fifth', 'done', 1),
      ],
    });
    expect([...info]).toEqual([
      ['post:on', { point: 'beforeBloom', priority: 3, state: 'on' }],
      ['post:off', { point: 'final', priority: 0, state: 'off' }],
      ['post:loading', expect.objectContaining({ state: 'waiting' })],
      ['post:retry', expect.objectContaining({ state: 'waiting' })],
      [
        'post:nofile',
        expect.objectContaining({
          state: 'waiting',
          reason: 'waits for its shader: no file post/nofile.glsl',
        }),
      ],
      [
        'post:broken',
        expect.objectContaining({
          state: 'failed',
          reason: 'its shader post/broken.glsl did not compile',
        }),
      ],
      [
        'post:fifth',
        expect.objectContaining({
          state: 'failed',
          reason: 'the pass does not run: 4 passes read prev already',
        }),
      ],
    ]);
  });
});
