import { describe, expect, it } from 'vitest';
import {
  addGraphPass,
  createRenderGraph,
  declareResource,
  rebindGraph,
  releaseGraphView,
  requestGraphCapture,
  resetGraphPass,
  runGraphFrame,
  setGraphPassEnabled,
} from '../graph';
import { fakeDevice } from '../testing/fake-gpu';
import { DEFAULT_BLOOM_SETTINGS } from './bloom';
import { clearPass } from './clear';
import { declarePost, POST_TARGET_USAGE } from './post';
import {
  addPostHistory,
  createPostHistories,
  disposePostHistories,
  POST_HISTORY_MAX_GAP,
  postHistoryBytes,
  preparePostHistory,
  removePostHistory,
} from './post-history';
import { DEFAULT_TONEMAP_SETTINGS } from './tonemap';
import {
  addPostPass,
  createUserPostPass,
  movePostPass,
  type UserPostPassOptions,
} from './user-post';

type ViewSpec = { scale?: number; height?: number; exclude?: string[] };

function setup() {
  let device = fakeDevice();
  /** The texture bound as `prev` in each user draw, by pass name (the groups live on: see the draw). */
  const prev = new Map<string, string>();
  const watch = () => {
    const encoderOf = device.createCommandEncoder.bind(device);
    device.createCommandEncoder = (e) => {
      const encoder = encoderOf(e);
      const begin = encoder.beginRenderPass.bind(encoder);
      encoder.beginRenderPass = (d) => {
        const pass = begin(d);
        pass.setBindGroup = (_i: number, group: GPUBindGroup | null | undefined) => {
          const { label, entries } = group as unknown as GPUBindGroupDescriptor;
          const all = [...(entries ?? [])];
          const e = all.find((x) => x.binding === 1)?.resource as GPUTextureView;
          if (all.length === 6) prev.set(label!, e.label.replace(/#.*/, ''));
        };
        return pass;
      };
      return encoder;
    };
  };
  watch();
  const g = createRenderGraph({ device, log: { warn: () => {} } });
  declareResource(g, { kind: 'texture', name: 'scene', usage: POST_TARGET_USAGE });
  addGraphPass(g, clearPass({ color: 'scene' }));
  declarePost(g, 'scene', {
    bloom: () => ({ ...DEFAULT_BLOOM_SETTINGS, enabled: false }),
    tonemap: () => DEFAULT_TONEMAP_SETTINGS,
  });
  let index = 0;
  const frame = (views: Record<string, ViewSpec> = { v: {} }, step = 1) => {
    prev.clear();
    device.log.calls.length = 0;
    index += step;
    runGraphFrame(
      g,
      Object.entries(views).map(([name, v]) => ({
        name,
        camera: null,
        resolution: { width: 256, height: v.height ?? 144 },
        activeScale: v.scale ?? 1,
        exclude: v.exclude ?? [],
      })),
      { time: 0, dt: 0, frameIndex: index },
    );
    return device.log.calls;
  };
  const lose = () => {
    device = fakeDevice();
    watch();
    rebindGraph(g, device);
  };
  const histories = createPostHistories();
  const add = (id = 'a', o: Partial<UserPostPassOptions> = {}) =>
    addPostPass(g, {
      point: 'final',
      priority: 0,
      pass: createUserPostPass({
        id,
        pipeline: () => ({ label: 'user' }) as unknown as GPURenderPipeline,
        history: addPostHistory(histories, id),
        ...o,
      }),
    });
  const writes = () => (device.queue as unknown as { writes: Array<[string, ArrayBuffer]> }).writes;
  return { g, frame, prev, histories, add, lose, writes, device: () => device };
}

const INPUT = 'v/graded';
const HISTORY = 'post:a history v';
const allocs = (calls: string[]) => calls.filter((c) => /^createTexture .*history/.test(c));
const frees = (calls: string[]) => calls.filter((c) => /^destroy .*history/.test(c));
const BYTES = 256 * 144 * 8;

describe('post history: allocation and ownership', () => {
  it('a pass without prev binds the zero texture and allocates nothing', () => {
    const { frame, prev, add, histories } = setup();
    add('a', { history: undefined });
    expect(frame().join('\n')).not.toMatch(/history/);
    expect(prev.get('post:a')).toBe('user fragment zero');
    expect(postHistoryBytes(histories)).toBe(0);
  });

  it('one texture per pass and view that draws it; the input first, then the own output', () => {
    const { frame, prev, add, histories } = setup();
    add();
    expect(postHistoryBytes(histories)).toBe(0);
    const views = { v: {}, w: { exclude: ['post:a'] } };
    expect(allocs(frame(views))).toEqual([`createTexture ${HISTORY} 256x144 rgba16float`]);
    expect(prev.get('post:a')).toBe(INPUT);
    const calls = frame(views);
    expect(allocs(calls)).toEqual([]);
    expect(prev.get('post:a')).toBe(HISTORY);
    expect(calls.filter((c) => c.startsWith('render post:'))).toEqual([
      'render post:a',
      'render post:a history',
    ]);
    expect(postHistoryBytes(histories)).toBe(BYTES);
  });

  it('prepared (G5R C8): no pipeline of a history is created inside a frame, on a new device too', async () => {
    const t = setup();
    t.add('b', { history: undefined });
    t.frame(); // what the chain itself creates
    for (const lost of [false, true]) {
      if (lost) {
        t.lose();
        t.frame({ v: { exclude: ['post:a'] } });
      }
      const device = t.device();
      const made: string[] = [];
      device.createRenderPipelineAsync = async (d) => {
        made.push(d.label!);
        return { label: d.label } as GPURenderPipeline;
      };
      await Promise.all([preparePostHistory(device), preparePostHistory(device)]);
      await preparePostHistory(device);
      expect(made).toEqual(['post history fsGuard', 'post history fsResample']);
      if (!lost) t.add();
      const calls = [...t.frame(), ...t.frame({ v: { scale: 0.5 } })];
      expect(calls.filter((c) => c.startsWith('render post:a history')).length).toBeGreaterThan(1);
      expect(calls.filter((c) => /^create(RenderPipeline|ShaderModule)/.test(c))).toEqual([]);
    }
  });

  it('a move, a new pipeline and a re-created pass keep it', () => {
    const { g, frame, prev, add, histories } = setup();
    let pipeline = { label: 'one' } as unknown as GPURenderPipeline;
    const remove = add('a', { pipeline: () => pipeline });
    frame();
    movePostPass(g, 'post:a', { point: 'beforeBloom', priority: 3 });
    pipeline = { label: 'two' } as unknown as GPURenderPipeline;
    let calls = frame();
    expect(prev.get('post:a')).toBe(HISTORY);
    expect([...allocs(calls), ...frees(calls)]).toEqual([]);
    remove();
    expect(postHistoryBytes(histories)).toBe(BYTES);
    add();
    calls = frame();
    expect(prev.get('post:a')).toBe(HISTORY);
    expect(allocs(calls)).toEqual([]);
  });

  it('the owner frees it; a pass that still draws sees its input and allocates nothing', () => {
    const { frame, prev, add, histories } = setup();
    add();
    const calls = frame();
    calls.length = 0;
    removePostHistory(histories, 'a');
    expect(frees(calls)).toEqual([`destroy ${HISTORY}`]);
    expect(allocs(frame())).toEqual([]);
    expect(prev.get('post:a')).toBe(INPUT);
    addPostHistory(histories, 'b');
    disposePostHistories(histories);
    expect(histories.passes.size).toBe(0);
  });

  it('a released view frees its texture only', () => {
    const { g, frame, prev, add, histories } = setup();
    add();
    const calls = frame({ v: {}, w: {} });
    calls.length = 0;
    releaseGraphView(g, 'w');
    expect(calls).toContain('destroy post:a history w');
    expect(calls).toContain('destroy post:a frame w');
    expect(postHistoryBytes(histories)).toBe(BYTES);
    frame();
    expect(prev.get('post:a')).toBe(HISTORY);
  });

  it('refuses the fifth pass; an id has one history; a removed one makes room', () => {
    const h = createPostHistories();
    const a = addPostHistory(h, 'a');
    for (const id of ['b', 'c', 'd']) addPostHistory(h, id);
    expect(addPostHistory(h, 'a')).toBe(a);
    expect(() => addPostHistory(h, 'e')).toThrow(/post pass e: at most 4 .*"prev".*a, b, c, d/);
    removePostHistory(h, 'b');
    expect(addPostHistory(h, 'e').id).toBe('e');
  });
});

describe('post history: when it restarts', () => {
  it('disabled: on again before the next frame continues, after a frame restarts (same texture)', () => {
    const { g, frame, prev, add } = setup();
    add();
    frame();
    setGraphPassEnabled(g, 'post:a', false);
    setGraphPassEnabled(g, 'post:a', true);
    frame();
    expect(prev.get('post:a')).toBe(HISTORY);
    setGraphPassEnabled(g, 'post:a', false);
    expect(frees(frame())).toEqual([]);
    setGraphPassEnabled(g, 'post:a', true);
    expect(allocs(frame())).toEqual([]);
    expect(prev.get('post:a')).toBe(INPUT);
    frame();
    expect(prev.get('post:a')).toBe(HISTORY);
  });

  it('left out of the view (panic bypass) or without a pipeline for a frame: restarts', () => {
    const { frame, prev, add } = setup();
    let ready = true;
    add('a', { pipeline: () => (ready ? ({} as GPURenderPipeline) : null) });
    frame();
    frame({ v: { exclude: ['post:a'] } });
    frame();
    expect(prev.get('post:a')).toBe(INPUT);
    ready = false;
    frame();
    ready = true;
    frame();
    expect(prev.get('post:a')).toBe(INPUT);
  });

  it('a frame in which any pass threw may be lost: restarts', () => {
    const { g, frame, prev, add } = setup();
    add();
    let fail = false;
    addPostPass(g, {
      point: 'final',
      priority: 1,
      pass: {
        name: 'bad',
        queue: 'post',
        encode() {
          if (fail) throw new Error('boom');
        },
      },
    });
    frame();
    fail = true;
    frame();
    expect(prev.get('post:a')).toBe(HISTORY);
    fail = false;
    frame();
    expect(prev.get('post:a')).toBe(INPUT);
    resetGraphPass(g, 'bad');
    frame();
    expect(prev.get('post:a')).toBe(HISTORY);
  });

  it('a reduced-rate view continues; one that paused for longer restarts', () => {
    const { frame, prev, add } = setup();
    add();
    frame();
    frame({ other: {} });
    frame();
    expect(prev.get('post:a')).toBe(HISTORY);
    frame({ v: {} }, POST_HISTORY_MAX_GAP + 1);
    expect(prev.get('post:a')).toBe(INPUT);
  });

  it('a render-size change: a new texture, from the input', () => {
    const { frame, prev, add, histories } = setup();
    add();
    frame();
    const calls = frame({ v: { height: 100 } });
    expect(frees(calls)).toEqual([`destroy ${HISTORY}`]);
    expect(allocs(calls)).toEqual([`createTexture ${HISTORY} 256x100 rgba16float`]);
    expect(prev.get('post:a')).toBe(INPUT);
    expect(postHistoryBytes(histories)).toBe(256 * 100 * 8);
  });

  it('a dynamic-resolution step: resampled once, the texture stays', () => {
    const { frame, prev, add, writes } = setup();
    add();
    frame();
    const calls = frame({ v: { scale: 0.5 } });
    expect([...allocs(calls), ...frees(calls)]).toEqual([]);
    expect(calls.filter((c) => c.startsWith('render post:'))).toEqual([
      'render post:a history resample',
      'render post:a history resample',
      'render post:a',
      'render post:a history',
    ]);
    expect(prev.get('post:a')).toBe(HISTORY);
    const sizes = writes().find(([l]) => l === 'post:a history sizes v')![1];
    expect([...new Float32Array(sizes)]).toEqual([128, 72, 256, 144]);
    expect(frame({ v: { scale: 0.5 } }).join('\n')).not.toMatch(/resample/);
  });

  it('a lost device: dropped, allocated again from the input', () => {
    const { frame, prev, add, lose, histories } = setup();
    add();
    frame();
    lose();
    expect(allocs(frame())).toEqual([`createTexture ${HISTORY} 256x144 rgba16float`]);
    expect(prev.get('post:a')).toBe(INPUT);
    expect(postHistoryBytes(histories)).toBe(BYTES);
  });
});

it('a frame capture lists the pass once, with its draws', async () => {
  const { g, frame, add } = setup();
  add();
  frame();
  const p = requestGraphCapture(g, { view: 'v' });
  for (let i = 0; i < 20 && g.capture_; i++) {
    await Promise.resolve();
    frame();
  }
  await Promise.resolve();
  (g.device!.queue as unknown as { flushDone(): void }).flushDone();
  const c = await p;
  const got = c.passes.filter((x) => x.name === 'post:a');
  expect(got).toHaveLength(1);
  expect(got[0]!.counters.draws).toBe(2);
  expect(got[0]!.error).toBeUndefined();
});
