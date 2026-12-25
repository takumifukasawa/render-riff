import { describe, expect, it, vi } from 'vitest';
import type { PostFileDeclaration } from '@render-riff/features';
import { applyControlSlots, createControlBindings, resolveParam } from '@render-riff/params';
import {
  addGraphPass,
  createRenderGraph,
  graphErrors,
  graphPasses,
  isGraphPassEnabled,
  type RenderGraph,
} from '@render-riff/render-graph';
import type { BoundTimeline, TimelineOutput } from '@render-riff/timeline';
import type { CompileResult } from '@render-riff/shader-compiler-wasm/types';
import type { CompileRequest, CompileResponse } from '../../../shared/compiler-protocol';
import type { FolderWatchHandlers, SketchApi } from '../../../shared/preload-api';
import type { EditorDiagnostic } from '../editor/diagnostics';
import {
  beginTimelineParams,
  commitTimelineParams,
  createTimelineParamPort,
  gatherTimelineParams,
  releaseTimelineParams,
} from './engine-service/timeline-params';
import { FILE_SLOT_RETRY_MS, restoreFileSlots } from './file-slots';
import { createPostParams } from './post-params';
import {
  applyPostShader,
  createPostPasses,
  disposePostPasses,
  framePostPasses,
  pendingPostPasses,
  renamePostPassLive,
  restartPostPasses,
  savePostPassValue,
  statePostPass,
  statsPostPasses,
  watchPostPasses,
} from './post-passes';

const DECLARED = /params: (\w+)=([\d.]+)/;

/** A compiler: `broken` fails at that word; `params: name=default` one float; `prev` reads it. */
function compileFake(req: CompileRequest): CompileResponse {
  const at = req.code.indexOf('broken');
  const p = DECLARED.exec(req.code);
  const post: PostFileDeclaration = {
    doc: null,
    reads: req.code.includes('prev') ? ['prev'] : [],
    params: p
      ? [
          {
            name: p[1]!,
            type: 'float',
            default: [Number(p[2])],
            min: 0,
            max: 10,
            unit: null,
            doc: '',
            offset: 0,
            size: 1,
          },
        ]
      : [],
  };
  return {
    sketchPath: req.sketchPath,
    fragmentId: req.fragmentId,
    revision: req.revision,
    result: {
      ok: at < 0,
      wgsl: at < 0 ? '/* wgsl */' : null,
      map: [],
      diagnostics:
        at < 0
          ? []
          : [
              {
                stage: 'parse',
                message: 'nope',
                location: { fragmentId: req.fragmentId, utf16: { start: at, end: at + 6 } },
              },
            ],
      assembledGlsl: '',
      fragments: [],
      ...(at < 0 ? { post } : {}),
    } as unknown as CompileResult,
    hostError: null,
    timing: { convertMs: 0, utilityRoundTripMs: 0, ipcRoundTripMs: 0 },
    wasmLoads: 1,
  };
}

vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
vi.stubGlobal('GPUBufferUsage', { VERTEX: 32, COPY_DST: 8, UNIFORM: 64, STORAGE: 128 });
vi.stubGlobal('GPUTextureUsage', { COPY_DST: 2, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 });

/** Labels of the pipelines created off the frame path. */
const pipelines: string[] = [];

const fakeDevice = () =>
  ({
    pushErrorScope: () => {},
    popErrorScope: async () => null,
    createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createSampler: () => ({}),
    createTexture: () => ({ createView: () => ({}) }),
    createBuffer: () => ({}),
    createRenderPipelineAsync: async (o: { label: string }) => {
      pipelines.push(o.label);
      return {};
    },
  }) as unknown as GPUDevice;

const json = (id: string, rest: Record<string, unknown> = {}) =>
  JSON.stringify({ version: 1, id, shader: 's.glsl', point: 'final', ...rest });

type Options = {
  watchFails?: boolean;
  now?: () => number;
  skipped?: string[];
  compile?: (req: CompileRequest) => CompileResponse;
};

function setup(files: Record<string, string>, o: Options = {}) {
  const disk = new Map(Object.entries(files));
  const gpu = { device: fakeDevice() as GPUDevice | null };
  const lost = fakeDevice();
  const graph: RenderGraph = createRenderGraph({ queues: ['post'] });
  for (const name of ['fullPass.scene', 'fullPass.post', 'gradeUser'])
    addGraphPass(graph, { name, queue: 'post' });
  const params = createPostParams();
  const log: [string, string][] = [];
  const diags = new Map<string, readonly EditorDiagnostic[]>();
  const shaders: string[][] = [];
  const applied = new Map<string, string>();
  const user = new Set<string>();
  const goneIds: string[] = [];
  let watching!: FolderWatchHandlers;
  const read = () =>
    [...disk].map(([file, text]) => ({ file, text })).sort((a, b) => (a.file < b.file ? -1 : 1));
  const sketch: SketchApi = {
    list: async () => [...disk.keys()].sort(),
    load: async (_dir, file) => {
      const t = disk.get(file!);
      if (t === undefined) throw new Error('ENOENT');
      return t;
    },
    functionFiles: async () => ({}),
    save: async () => {},
    replace: async () => ({ ok: true }),
    onExternalChange: () => () => {},
    watchFolder: (folder, on) => {
      expect(folder).toBe('post');
      watching = on;
      if (o.watchFails) on.onError?.('no more watches');
      else on.onFiles(read());
      return () => {};
    },
  };
  const p = createPostPasses({
    device: () => gpu.device,
    // the lost one while the host recovers, as render-host.ts does
    acquire: async () => gpu.device ?? lost,
    compile: async (req) => (o.compile ?? compileFake)(req),
    onDiagnostics: (id, list) => {
      diags.set(id, list);
      for (const x of list) log.push([id, x.message]);
    },
    onShaders: (files) => void shaders.push([...files]),
    sketch,
    ready: async () => {},
    hasSource: (id) => user.has(id) || !!o.skipped?.includes(id),
    skipped: (id) => !!o.skipped?.includes(id),
    appliedText: (id) => applied.get(id),
    onAutoApplied: (id, text) => void applied.set(id, text),
    onReleased: (id) => void applied.delete(id),
    ...(o.now ? { now: o.now } : {}),
    params,
    graph: () => graph,
    onParamsGone: (ids) => void goneIds.push(...ids),
  });
  const settle = async () => {
    for (let i = 0; i < 12; i++) {
      framePostPasses(p);
      await new Promise((r) => setTimeout(r, 0));
    }
  };
  watchPostPasses(p);
  return {
    p,
    user,
    lose: () => void (gpu.device = null),
    /** What the engine service does once the host has a new device. */
    recover: () => {
      gpu.device = fakeDevice();
      restoreFileSlots(p.slots);
    },
    disk,
    gpu,
    graph,
    params,
    log,
    applied,
    goneIds,
    settle,
    write: (file: string, text: string) => {
      const kind = disk.has(file) ? 'changed' : 'added';
      disk.set(file, text);
      watching.onChange({ folder: 'post', file, kind, text });
    },
    remove: (file: string) => {
      disk.delete(file);
      watching.onChange({ folder: 'post', file, kind: 'removed' });
    },
    misnamed: (files: string[]) => watching.onMisnamed!(files),
    diags,
    shaders,
    messages: (id: string) => (diags.get(id) ?? []).map((x) => x.message),
    /** The passes that are on, in graph order. */
    on: () =>
      graphPasses(graph)
        .map((x) => x.name)
        .filter((n) => n.startsWith('post:') && isGraphPassEnabled(graph, n))
        .map((n) => n.slice('post:'.length)),
    order: () => graphPasses(graph).map((x) => x.name),
    value: (id: string) => params.values()[id],
    info: (id: string) => statsPostPasses(p).passes.find((x) => x.id === id)!,
  };
}

const AMOUNT = '// params: amount=2';

describe('post passes (G5P3)', () => {
  it('no post/ folder: no pass, no param, nothing pending', async () => {
    const t = setup({});
    const before = t.order();
    await t.settle();
    expect(t.order()).toEqual(before);
    expect(t.params.files.revision).toBe(0);
    expect(pendingPostPasses(t.p)).toEqual([]);
    expect(t.log).toEqual([]);
  });

  it('two files on one shader: two passes in priority order, one pipeline, own values', async () => {
    const t = setup({
      'a.post.json': json('a', { priority: 2, values: { amount: 5 } }),
      'b.post.json': json('b', { priority: 1 }),
      's.glsl': AMOUNT,
      'grade.glsl': 'vec3 grade()',
    });
    framePostPasses(t.p);
    expect(t.on()).toEqual([]); // in the graph, off: no pipeline yet
    expect(t.order()).toContain('post:a');
    expect(pendingPostPasses(t.p)).toEqual(['s.glsl']);
    await t.settle();
    expect(t.on()).toEqual(['b', 'a']);
    expect(statsPostPasses(t.p).builds).toBe(1);
    expect(pendingPostPasses(t.p)).toEqual([]);
    expect([t.value('post.a.amount'), t.value('post.b.amount')]).toEqual([5, 2]);
    expect(t.info('a')).toMatchObject({ on: true, point: 'final', priority: 2, problems: [] });
    expect(t.log).toEqual([]);
  });

  it('point, priority, enabled, mix and values: no pipeline, no new pass object, history kept', async () => {
    const t = setup({ 'a.post.json': json('a'), 's.glsl': `${AMOUNT} prev` });
    await t.settle();
    const pass = graphPasses(t.graph).find((x) => x.name === 'post:a');
    const history = t.p.histories.passes.get('a');
    expect(history).toBeDefined();
    t.write('a.post.json', json('a', { point: 'beforeBloom', priority: 3, mix: 0.5 }));
    await t.settle();
    expect(t.order().slice(0, 2)).toEqual(['fullPass.scene', 'post:a']);
    t.write('a.post.json', json('a', { enabled: false, values: { amount: 1 } }));
    await t.settle();
    expect(t.on()).toEqual([]);
    t.write('a.post.json', json('a'));
    await t.settle();
    expect(t.on()).toEqual(['a']);
    expect(graphPasses(t.graph).find((x) => x.name === 'post:a')).toBe(pass);
    expect(t.p.histories.passes.get('a')).toBe(history);
    expect(statsPostPasses(t.p).builds).toBe(1);
  });

  it('live > file > declared; an edit resets only the params whose value it changed', async () => {
    const t = setup({ 'a.post.json': json('a', { values: { amount: 5 } }), 's.glsl': AMOUNT });
    await t.settle();
    t.params.set('post.a.amount', 7);
    t.params.set('post.a.mix', 0.25);
    t.write('a.post.json', json('a', { priority: 1, mix: 0.75, values: { amount: 5 } }));
    await t.settle();
    expect([t.value('post.a.amount'), t.value('post.a.mix')]).toEqual([7, 0.75]);
    t.write('a.post.json', json('a')); // the value is taken out: the declared default
    await t.settle();
    expect([t.value('post.a.amount'), t.value('post.a.mix')]).toEqual([2, 1]);
    t.params.set('post.a.enabled', false);
    framePostPasses(t.p);
    expect(t.on()).toEqual([]);
    restartPostPasses(t.p);
    framePostPasses(t.p);
    expect(t.on()).toEqual(['a']);
  });

  it('values the shader does not take are named and ignored; the rest runs', async () => {
    const t = setup({
      'a.post.json': json('a', { values: { amount: 50, other: 1 } }),
      's.glsl': AMOUNT,
    });
    await t.settle();
    expect(t.value('post.a.amount')).toBe(2);
    expect(t.messages('post/a.post.json')).toEqual([
      'values.amount: out of range [0, 10] (this value is ignored)',
      'values.other: unknown param (the shader declares amount) (this value is ignored)',
    ]);
    expect(t.on()).toEqual(['a']);
  });

  it('a broken JSON keeps the settings, a broken or deleted GLSL the pipeline: one diagnostic each', async () => {
    const t = setup({ 'a.post.json': json('a', { mix: 0.5 }), 's.glsl': AMOUNT });
    await t.settle();
    t.write('a.post.json', '{');
    await t.settle();
    expect(t.on()).toEqual(['a']);
    expect(t.value('post.a.mix')).toBe(0.5);
    expect(t.log).toEqual([['post/a.post.json', expect.stringMatching(/^not JSON/)]]);
    t.write('a.post.json', json('a', { mix: 0.5 }));
    await t.settle();
    expect(t.messages('post/a.post.json')).toEqual([]);

    t.write('s.glsl', `${AMOUNT}\nbroken`);
    await t.settle();
    expect(t.messages('post.s')).toEqual(['nope']);
    expect(t.diags.get('post.s')![0]!.position?.line).toBe(2);
    expect(t.on()).toEqual(['a']);
    t.write('s.glsl', AMOUNT);
    await t.settle();
    expect(t.messages('post.s')).toEqual([]);

    t.remove('s.glsl');
    await t.settle();
    expect(t.messages('post.s')).toEqual([expect.stringMatching(/^the file is gone/)]);
    expect(t.on()).toEqual(['a']);
    t.write('s.glsl', AMOUNT);
    await t.settle();
    expect(t.messages('post.s')).toEqual([]);
  });

  it('a new shader that does not compile keeps the drawn version as a whole', async () => {
    const t = setup({ 'a.post.json': json('a'), 's.glsl': AMOUNT, 'bad.glsl': 'broken' });
    await t.settle();
    t.write('a.post.json', json('a', { shader: 'bad.glsl', point: 'beforeBloom' }));
    await t.settle();
    expect(t.info('a')).toMatchObject({ on: true, point: 'final', file: { shader: 's.glsl' } });
    t.write('bad.glsl', '// params: other=1');
    await t.settle();
    expect(t.info('a')).toMatchObject({ on: true, point: 'beforeBloom' });
    expect(Object.keys(t.info('a').values)).toEqual(['enabled', 'mix', 'other']);
    expect(t.goneIds).toEqual(['post.a.amount']);
  });

  it('a JSON may come before its GLSL; a deleted JSON takes the pass and its params out', async () => {
    const t = setup({});
    await t.settle();
    t.write('a.post.json', json('a'));
    await t.settle();
    expect(t.on()).toEqual([]);
    expect(t.messages('post.s')).toEqual([expect.stringMatching(/cannot load post\/s.glsl/)]);
    t.write('s.glsl', `${AMOUNT} prev`);
    await t.settle();
    expect(t.on()).toEqual(['a']);
    expect(t.log).toHaveLength(1);
    t.remove('a.post.json');
    expect(t.on()).toEqual(['a']); // until the frame boundary
    framePostPasses(t.p);
    expect(t.on()).toEqual(['a']); // one more frame: it may be a rename
    framePostPasses(t.p);
    expect(t.order()).not.toContain('post:a');
    expect(t.p.histories.passes.size).toBe(0);
    expect(t.params.set('post.a.amount', 1)).toBe(false);
    expect(t.goneIds).toEqual(['post.a.enabled', 'post.a.mix', 'post.a.amount']);
  });

  it('a MIDI slot on a param whose file went does nothing, and works again when it is back', async () => {
    const t = setup({ 'a.post.json': json('a'), 's.glsl': AMOUNT });
    await t.settle();
    const warn = vi.fn();
    const midi = createControlBindings(t.params.registry, ['post.a.amount'], [0], { warn });
    applyControlSlots(midi, [0.5]);
    expect(t.value('post.a.amount')).toBe(5);
    t.remove('a.post.json');
    await t.settle();
    applyControlSlots(midi, [0.6]);
    applyControlSlots(midi, [0.7]);
    expect(warn).toHaveBeenCalledTimes(1);
    t.write('a.post.json', json('a'));
    await t.settle();
    expect(t.value('post.a.amount')).toBe(2); // the file's, until the knob moves
    applyControlSlots(midi, [0.8]);
    expect(t.value('post.a.amount')).toBe(8);
  });

  it('a timeline track on such a param warns while the file is gone, and holds the new one after', async () => {
    const t = setup({ 'a.post.json': json('a'), 's.glsl': AMOUNT });
    await t.settle();
    const port = createTimelineParamPort(
      (id) => resolveParam(t.params.registry, id),
      () => t.params.files.revision, // as engine-service/timeline.ts
    );
    const bound = {
      fields: [{ target: 'param', field: 'post.a.amount', tuple: false, liveOverride: false }],
    } as unknown as BoundTimeline;
    const out = {
      fields: [{ numbers: [4], weights: [1], values: [null], written: [1] }],
    } as unknown as TimelineOutput;
    const warned: string[] = [];
    const frame = () => {
      beginTimelineParams(port);
      gatherTimelineParams(port, bound, out);
      commitTimelineParams(port, (m) => void warned.push(m));
    };
    frame();
    expect(t.value('post.a.amount')).toBe(4);
    t.remove('a.post.json');
    await t.settle();
    frame();
    expect(warned).toEqual([expect.stringMatching(/param post.a.amount is not known here/)]);
    t.write('a.post.json', json('a', { values: { amount: 3 } }));
    await t.settle();
    expect(t.value('post.a.amount')).toBe(3);
    frame();
    expect(t.value('post.a.amount')).toBe(4);
    t.write('a.post.json', json('a', { values: { amount: 1 } })); // edited while held: the base
    await t.settle();
    expect(t.value('post.a.amount')).toBe(4); // M3a: also in the frame before the next evaluation
    frame();
    expect(t.value('post.a.amount')).toBe(4);
    releaseTimelineParams(port);
    expect(t.value('post.a.amount')).toBe(1);
    expect(warned).toHaveLength(1);
  });

  it('tells which GLSL files the passes name, once per change', async () => {
    const t = setup({ 'a.post.json': json('a'), 's.glsl': AMOUNT, 'other.glsl': AMOUNT });
    await t.settle();
    t.write('b.post.json', json('b'));
    await t.settle();
    t.write('b.post.json', json('b', { shader: 'other.glsl' }));
    await t.settle();
    t.remove('a.post.json');
    await t.settle();
    expect(t.shaders).toEqual([['s.glsl'], ['other.glsl', 's.glsl'], ['other.glsl']]);
  });

  it('the 17th file: one diagnostic, the others run; it comes in when one goes', async () => {
    const files: Record<string, string> = { 's.glsl': AMOUNT };
    for (let i = 10; i < 27; i++) files[`p${i}.post.json`] = json(`p${i}`);
    const t = setup(files);
    await t.settle();
    expect(t.on()).toHaveLength(16);
    expect(statsPostPasses(t.p).waiting).toEqual(['p26']);
    t.write('p26.post.json', json('p26', { priority: -1 }));
    await t.settle();
    expect(t.log).toEqual([
      ['post/p26.post.json', 'too many post files: p26.post.json is not used (limit 16 files)'],
    ]);
    t.remove('p10.post.json');
    await t.settle();
    expect(t.on()[0]).toBe('p26');
    expect(t.messages('post/p26.post.json')).toEqual([]);
  });

  it('S3: a file whose name is not allowed: one diagnostic that says the rule, until it is gone', async () => {
    const t = setup({ 'a.post.json': json('a'), 's.glsl': AMOUNT });
    t.misnamed(['my pass.post.json']);
    t.misnamed(['my pass.post.json', 'scan.json']);
    expect(t.log.map(([id]) => id)).toEqual(['post/my pass.post.json', 'post/scan.json']);
    expect(t.log[0]![1]).toMatch(/is <name>\.glsl or <name>\.post\.json, <name> = 1 to 64 letters/);
    t.misnamed(['scan.json']);
    expect(t.messages('post/my pass.post.json')).toEqual([]);
    expect(t.messages('post/scan.json')).toHaveLength(1);
  });

  it('C10: removed, another added, back again, all within a frame: still 16 passes', async () => {
    const files: Record<string, string> = { 's.glsl': AMOUNT };
    for (let i = 0; i < 16; i++) files[`p${i}.post.json`] = json(`p${i}`);
    const t = setup(files);
    await t.settle();
    t.remove('p0.post.json');
    t.write('q.post.json', json('q'));
    t.write('p0.post.json', json('p0'));
    await t.settle();
    expect(t.on()).toHaveLength(16);
    expect(t.on()).toContain('q');
    expect(t.messages('post/p0.post.json')).toEqual([expect.stringMatching(/^too many/)]);
    t.remove('p1.post.json');
    await t.settle();
    expect(t.on()).toHaveLength(16);
    expect(t.on()).toContain('p0');
    expect(t.messages('post/p0.post.json')).toEqual([]);
  });

  it('C2: a rename, reported together: every frame draws exactly one of the two passes', async () => {
    const t = setup({ 'a.post.json': json('a'), 's.glsl': AMOUNT });
    await t.settle();
    t.remove('a.post.json');
    t.write('b.post.json', json('b'));
    framePostPasses(t.p);
    expect(t.on()).toEqual(['b']);
    // a frame between the two messages
    t.remove('b.post.json');
    framePostPasses(t.p);
    expect(t.on()).toEqual(['b']);
    t.write('c.post.json', json('c'));
    framePostPasses(t.p);
    expect(t.on()).toEqual(['c']);
    t.remove('c.post.json');
    framePostPasses(t.p);
    framePostPasses(t.p);
    expect(t.on()).toEqual([]);
  });

  it('C8: the history pipelines are built before the first shader that reads prev, on each device', async () => {
    pipelines.length = 0;
    const t = setup({ 'a.post.json': json('a'), 's.glsl': AMOUNT });
    await t.settle();
    expect(pipelines).toEqual(['post pass']);
    const withPrev = ['post history fsGuard', 'post history fsResample', 'post pass'];
    pipelines.length = 0;
    t.write('s.glsl', `${AMOUNT} prev`);
    await t.settle();
    expect(pipelines).toEqual(withPrev);
    pipelines.length = 0;
    t.lose();
    t.recover();
    await t.settle();
    expect(pipelines).toEqual(withPrev);
    expect(t.on()).toEqual(['a']);
  });

  it('the fifth pass that reads prev does not run until another one gives its history back', async () => {
    const files: Record<string, string> = { 's.glsl': 'prev', 'plain.glsl': '' };
    for (const id of 'abcde') files[`${id}.post.json`] = json(id);
    const t = setup(files);
    await t.settle();
    expect(t.on()).toEqual(['a', 'b', 'c', 'd']);
    expect(t.log).toEqual([
      ['post/e.post.json', expect.stringMatching(/does not run: .*at most 4 post passes/)],
    ]);
    t.write('e.post.json', json('e', { mix: 0.5 }));
    t.write('b.post.json', json('b', { shader: 'plain.glsl' }));
    await t.settle();
    expect(t.on()).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(t.messages('post/e.post.json')).toEqual([]);
  });

  it('a lost device: off until the source is applied on the new one; same params, same history', async () => {
    const t = setup({ 'a.post.json': json('a'), 's.glsl': `${AMOUNT} prev` });
    await t.settle();
    t.params.set('post.a.amount', 9);
    const history = t.p.histories.passes.get('a');
    t.gpu.device = null;
    framePostPasses(t.p);
    t.gpu.device = fakeDevice();
    framePostPasses(t.p);
    expect(t.on()).toEqual([]);
    void applyPostShader(t.p, 'post.s', t.applied.get('post.s')!); // the engine service does
    await t.settle();
    expect(t.on()).toEqual(['a']);
    expect(t.value('post.a.amount')).toBe(9);
    expect(t.p.histories.passes.get('a')).toBe(history);
  });

  it('C3: what is said about a shader goes with the last pass that names it, and comes back with one', async () => {
    const t = setup({
      'a.post.json': json('a'),
      'b.post.json': json('b', { shader: 'x.glsl' }),
      'x.glsl': 'broken',
    });
    await t.settle();
    expect(t.messages('post.s')).toEqual(['cannot load post/s.glsl: no such file']);
    expect(t.messages('post.x')).toEqual(['nope']);
    t.remove('a.post.json');
    t.remove('b.post.json');
    await t.settle();
    expect([t.messages('post.s'), t.messages('post.x')]).toEqual([[], []]);
    t.write('a.post.json', json('a'));
    t.write('b.post.json', json('b', { shader: 'x.glsl' }));
    await t.settle();
    expect(t.messages('post.s')).toEqual(['cannot load post/s.glsl: no such file']);
    expect(t.messages('post.x')).toEqual(['nope']);
    // the JSON goes first, its broken shader some frames later
    t.remove('b.post.json');
    await t.settle();
    t.remove('x.glsl');
    await t.settle();
    expect(t.messages('post.x')).toEqual([]);
  });

  it('C3: a shader edited after its last pass went says nothing', async () => {
    const t = setup({ 'a.post.json': json('a'), 's.glsl': AMOUNT });
    await t.settle();
    t.remove('a.post.json');
    framePostPasses(t.p);
    framePostPasses(t.p);
    t.write('s.glsl', 'broken');
    await t.settle();
    expect([t.log, t.messages('post.s')]).toEqual([[], []]);
  });

  it('C4: a shader the crash-loop breaker left out: one diagnostic, failed for the API, until it is edited', async () => {
    const t = setup({ 'a.post.json': json('a'), 's.glsl': AMOUNT }, { skipped: ['post.s'] });
    await t.settle();
    expect(t.on()).toEqual([]);
    expect(t.log).toEqual([['post.s', expect.stringMatching(/did not survive the last start/)]]);
    expect(statePostPass(t.p, 'a')).toMatchObject({
      state: 'failed',
      errors: [expect.stringMatching(/^post\/s.glsl: not loaded/)],
    });
    t.write('s.glsl', `${AMOUNT} // lighter`);
    await t.settle();
    expect(t.on()).toEqual(['a']);
    expect(t.messages('post.s')).toEqual([]);
    expect(statePostPass(t.p, 'a').state).toBe('ready');
  });

  it('C1: an edit made while the device is lost wins after the recovery', async () => {
    const t = setup({ 'a.post.json': json('a'), 's.glsl': AMOUNT });
    await t.settle();
    t.lose();
    t.write('s.glsl', '// params: amount=9');
    await t.settle();
    t.recover();
    await t.settle();
    expect(t.on()).toEqual(['a']);
    expect(t.value('post.a.amount')).toBe(9);
    expect(t.applied.get('post.s')).toBe('// params: amount=9');
    expect(t.messages('post.s')).toEqual([]);
  });

  it('C1: the same for an apply of the user, whether it ended before the recovery or not', async () => {
    for (const ended of [true, false]) {
      const t = setup({ 'a.post.json': json('a'), 's.glsl': AMOUNT });
      await t.settle();
      t.lose();
      t.user.add('post.s');
      const done = applyPostShader(t.p, 'post.s', '// params: amount=9')!;
      if (ended) expect((await done).status).toBe('gpu-failed');
      t.recover();
      await t.settle();
      expect([t.on(), t.value('post.a.amount'), t.messages('post.s')]).toEqual([['a'], 9, []]);
    }
  });

  it('C1: a file that does not compile keeps its diagnostic; the last good text draws again', async () => {
    const t = setup({ 'a.post.json': json('a'), 's.glsl': AMOUNT });
    await t.settle();
    t.write('s.glsl', 'broken');
    await t.settle();
    t.lose();
    await t.settle();
    t.recover();
    await t.settle();
    expect(t.on()).toEqual(['a']);
    expect(t.messages('post.s')).toEqual(['nope']);
    expect(statePostPass(t.p, 'a').state).toBe('failed');
    // broken during the loss
    t.lose();
    t.write('s.glsl', 'broken again');
    await t.settle();
    t.recover();
    await t.settle();
    expect([t.on(), t.messages('post.s')]).toEqual([['a'], ['nope']]);
    // and the file as it was clears it
    t.write('s.glsl', AMOUNT);
    await t.settle();
    expect(t.messages('post.s')).toEqual([]);
  });

  it('C1: the compiler host is down during the recovery: tried again, then the diagnostic goes', async () => {
    let clock = 0;
    let down = false;
    const t = setup(
      { 'a.post.json': json('a'), 's.glsl': AMOUNT },
      {
        now: () => clock,
        compile: (req) =>
          down ? { ...compileFake(req), result: null, hostError: 'down' } : compileFake(req),
      },
    );
    await t.settle();
    t.lose();
    down = true;
    t.recover();
    await t.settle();
    expect([t.on(), t.messages('post.s')]).toEqual([[], ['compiler host: down']]);
    down = false;
    clock += FILE_SLOT_RETRY_MS;
    await t.settle();
    expect([t.on(), t.messages('post.s')]).toEqual([['a'], []]);
  });

  it('a pass that threw gets another try when its shader is fixed', async () => {
    const t = setup({ 'a.post.json': json('a'), 's.glsl': AMOUNT });
    await t.settle();
    t.graph.errors_.set('post:a', {
      pass: 'post:a',
      phase: 'encode',
      message: 'x',
      count: 1,
      disabled: true,
    } as never);
    t.write('a.post.json', json('a', { mix: 0.5 }));
    await t.settle();
    expect(graphErrors(t.graph)).toHaveLength(1);
    t.write('s.glsl', `${AMOUNT} // fixed`);
    await t.settle();
    expect(graphErrors(t.graph)).toEqual([]);
  });

  it('C9: a pass that threw gets another try when its file names another shader', async () => {
    const t = setup({ 'a.post.json': json('a'), 's.glsl': AMOUNT, 'x.glsl': AMOUNT });
    await t.settle();
    t.graph.errors_.set('post:a', {
      pass: 'post:a',
      phase: 'encode',
      message: 'x',
      count: 1,
      disabled: true,
    } as never);
    t.write('a.post.json', json('a', { shader: 'x.glsl' }));
    await t.settle();
    expect(t.info('a').file!.shader).toBe('x.glsl');
    expect(graphErrors(t.graph)).toEqual([]);
  });

  it('session values: a param declared after the resume takes its value, a file added later does not', async () => {
    const t = setup({ 'a.post.json': json('a'), 's.glsl': AMOUNT });
    expect(savePostPassValue(t.p, 'bloom.x', 1)).toBe(false);
    expect(savePostPassValue(t.p, 'post.a.amount', 6)).toBe(true);
    savePostPassValue(t.p, 'post.b.amount', 6);
    savePostPassValue(t.p, 'post.a.enabled', 'bad');
    vi.spyOn(console, 'warn').mockImplementationOnce(() => {});
    await t.settle();
    expect(t.value('post.a.amount')).toBe(6);
    t.write('b.post.json', json('b'));
    await t.settle();
    expect(t.value('post.b.amount')).toBe(2);
  });

  it.each(['before', 'between', 'after'] as const)(
    'M4R: a rename heard of %s the folder watch: values moved live stay, the file has the others',
    async (when) => {
      const t = setup({ 'a.post.json': json('a', { mix: 0.5 }), 's.glsl': AMOUNT });
      await t.settle();
      t.params.set('post.a.amount', 7);
      const rename = () => renamePostPassLive(t.p, 'a', 'b');
      if (when === 'before') rename();
      t.remove('a.post.json');
      await t.settle();
      if (when === 'between') rename();
      t.write('b.post.json', json('b', { mix: 0.25 }));
      await t.settle();
      if (when === 'after') rename();
      expect([t.value('post.b.amount'), t.value('post.b.mix')]).toEqual([7, 0.25]);
      // a new pass of the old name is a new one
      t.write('a.post.json', json('a'));
      await t.settle();
      expect(t.value('post.a.amount')).toBe(2);
      restartPostPasses(t.p);
      expect(t.value('post.b.amount')).toBe(2);
    },
  );

  it('a folder that cannot be watched is read once', async () => {
    vi.spyOn(console, 'warn').mockImplementationOnce(() => {});
    const t = setup({ 'a.post.json': json('a'), 's.glsl': AMOUNT }, { watchFails: true });
    expect(pendingPostPasses(t.p)).toEqual(['post/']);
    await t.settle();
    expect(t.on()).toEqual(['a']);
  });

  it('dispose takes everything out', async () => {
    const t = setup({ 'a.post.json': json('a'), 's.glsl': AMOUNT });
    await t.settle();
    disposePostPasses(t.p);
    expect(t.order()).toEqual(['fullPass.scene', 'fullPass.post', 'gradeUser']);
    expect(t.params.files.sets.size).toBe(0);
  });
});
