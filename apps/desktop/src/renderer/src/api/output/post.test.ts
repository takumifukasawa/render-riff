// G5P4: `post.*` over the running passes (host/post-passes.ts, fake GPU) with the real shader
// compiler and a folder in memory.
import { existsSync } from 'node:fs';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { DEFAULT_POST_GLSL } from '@render-riff/features';
import { loadShaderCompiler, wasmEntryPath } from '@render-riff/shader-compiler-wasm';
import { addGraphPass, createRenderGraph } from '@render-riff/render-graph';
import {
  compileOptionsFor,
  type CompileRequest,
  type CompileResponse,
} from '../../../../shared/compiler-protocol';
import type { SketchApi } from '../../../../shared/preload-api';
import { createPostParams } from '../../host/post-params';
import {
  changedPostFile,
  createPostPasses,
  framePostPasses,
  removedPostFile,
  statsPostPasses,
  watchPostPasses,
} from '../../host/post-passes';
import { createApiHandlerRegistry, dispatchApiCall } from '../registry';
import { POST_EXAMPLE } from './post-blocks';
import { createPostDocs, registerOutputPostHandlers } from './post';

const HALF = 'vec3 post(vec3 color, vec2 uv) { return color * 0.5; }\n';
const pass = (id: string, rest: Record<string, unknown> = {}) =>
  `${JSON.stringify({ version: 1, id, shader: 'lines.glsl', point: 'final', ...rest }, null, 2)}\n`;

const fakeDevice = () =>
  ({
    pushErrorScope: () => {},
    popErrorScope: async () => null,
    createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createSampler: () => ({}),
    createTexture: () => ({ createView: () => ({}) }),
    createRenderPipelineAsync: async () => ({}),
  }) as unknown as GPUDevice;

let sc: ReturnType<typeof loadShaderCompiler>;
beforeAll(() => {
  if (!existsSync(wasmEntryPath)) throw new Error('build the wasm first: npm run build:wasm');
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
  vi.stubGlobal('GPUBufferUsage', { VERTEX: 32, COPY_DST: 8, UNIFORM: 64, STORAGE: 128 });
  vi.stubGlobal('GPUTextureUsage', { COPY_DST: 2, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 });
  sc = loadShaderCompiler(wasmEntryPath);
});

type Reply = { result?: Record<string, unknown>; error?: { code: string; message: string } };

function setup(files: Record<string, string> = {}, o: { frames?: boolean } = {}) {
  const disk = new Map(Object.entries(files));
  /** Called inside `replace`, before it compares: an edit from outside at the worst moment. */
  const race: { edit: (() => void) | null; after?: () => void } = { edit: null };
  const unreadable = new Set<string>();
  const compile = async (req: CompileRequest): Promise<CompileResponse> => ({
    sketchPath: req.sketchPath,
    fragmentId: req.fragmentId,
    revision: req.revision,
    result: sc.compile(req.code, compileOptionsFor(req.fragmentId)),
    hostError: null,
    timing: { convertMs: 0, utilityRoundTripMs: 0, ipcRoundTripMs: 0 },
    wasmLoads: 1,
  });
  const sketch: SketchApi = {
    list: async () => [...disk.keys()].sort(),
    load: async (_dir, file) => {
      if (unreadable.has(file!)) throw new Error('too large');
      const t = disk.get(file!);
      if (t === undefined) throw new Error('ENOENT');
      return t;
    },
    functionFiles: async () => ({}),
    save: () => Promise.reject(new Error('post.* saves with replace')),
    replace: async (_dir, file, text, expected) => {
      race.edit?.();
      const current = disk.get(file) ?? null;
      if (current !== expected) return { ok: false, current };
      disk.set(file, text);
      race.after?.();
      return { ok: true };
    },
    onExternalChange: () => () => {},
    watchFolder: (_folder, on) => {
      on.onFiles([...disk].map(([file, text]) => ({ file, text })));
      return () => {};
    },
  };
  const device = fakeDevice();
  const graph = createRenderGraph({ queues: ['post'] });
  for (const name of ['fullPass.scene', 'fullPass.post', 'gradeUser'])
    addGraphPass(graph, { name, queue: 'post' });
  const params = createPostParams();
  const passes = createPostPasses({
    device: () => device,
    acquire: async () => device,
    compile,
    onDiagnostics: () => {},
    sketch,
    ready: async () => {},
    hasSource: () => false,
    params,
    graph: () => graph,
  });
  watchPostPasses(passes);
  const docs = createPostDocs({ sketch, compile, passes: () => passes, waitMs: 300 });
  const api = createApiHandlerRegistry('output');
  registerOutputPostHandlers(api, () => docs);
  /** Call a method while the output draws frames. */
  const raw = async (method: string, p: unknown = {}): Promise<Reply> => {
    let done = false;
    const answer = dispatchApiCall(api, { id: 1, method: `post.${method}`, params: p }).finally(
      () => void (done = true),
    );
    while (!done) {
      if (o.frames !== false) framePostPasses(passes);
      await new Promise((r) => setTimeout(r, 1));
    }
    return (await answer) as Reply;
  };
  const call = async (method: string, p: unknown = {}) => {
    const r = await raw(method, p);
    if (r.error) throw new Error(`${r.error.code}: ${r.error.message}`);
    return r.result!;
  };
  return {
    disk,
    race,
    unreadable,
    raw,
    call,
    params,
    outside: (file: string, text: string) => {
      disk.set(file, text);
      changedPostFile(passes, file, text);
    },
    removed: (file: string) => {
      disk.delete(file);
      removedPostFile(passes, file);
    },
    json: (name: string) => JSON.parse(disk.get(`${name}.post.json`)!) as Record<string, unknown>,
    info: (id: string) => statsPostPasses(passes).passes.find((x) => x.id === id),
    builds: () => statsPostPasses(passes).builds,
  };
}

const set = (path: string[], value: unknown) => ({ op: 'set', path, value });

describe('G5R: files that fail, change or stay behind', () => {
  it('C5: one file that cannot be read does not hide the others, and is not edited', async () => {
    const t = setup({ 'a.post.json': pass('a'), 'big.post.json': pass('big'), 'lines.glsl': HALF });
    await t.call('get', { name: 'big' });
    t.unreadable.add('big.post.json');
    const problem = 'post/big.post.json: cannot read: too large';
    expect(await t.call('list')).toMatchObject({
      passes: [
        { name: 'a', status: 'ok' },
        { name: 'big', status: 'bad', problems: [problem] },
      ],
    });
    expect(await t.call('get', { name: 'big' })).toMatchObject({
      status: 'bad',
      problems: [problem],
      canUndo: false,
    });
    const r = await t.raw('apply', { name: 'big', ops: [set(['mix'], 0.5)] });
    expect(r.error).toMatchObject({ code: 'invalid', message: expect.stringContaining(problem) });
    t.unreadable.clear();
    expect(await t.call('get', { name: 'big' })).toMatchObject({ status: 'ok', canUndo: false });
  });

  it('C6: a create that failed between its two files can be repeated', async () => {
    const t = setup();
    let n = 0;
    t.race.edit = () => {
      if (++n === 2) throw new Error('ENOSPC');
    };
    const args = { name: 'l', point: 'final', glsl: HALF };
    expect((await t.raw('create', args)).error).toBeDefined();
    expect([...t.disk.keys()]).toEqual(['l.glsl']);
    t.race.edit = null;
    expect(await t.call('create', args)).toMatchObject({ status: 'applied' });
    // another text is still never written over
    const other = await t.raw('create', {
      ...args,
      name: 'm',
      shader: 'l.glsl',
      glsl: `${HALF}\n`,
    });
    expect(other.error).toMatchObject({ message: expect.stringMatching(/l\.glsl already exists/) });
    expect(t.disk.get('l.glsl')).toBe(HALF);
  });

  it('C7: an edit from outside right after the save is not answered as the outcome of the call', async () => {
    const t = setup({ 'a.post.json': pass('a'), 'lines.glsl': HALF });
    await t.call('list');
    t.race.after = () => void setTimeout(() => t.outside('a.post.json', 'not json'), 0);
    const r = await t.call('apply', { name: 'a', ops: [set(['mix'], 0.5)] });
    expect(r).toMatchObject({
      status: 'stored',
      errors: [],
      warnings: [expect.stringMatching(/a\.post\.json was changed again after this edit/)],
    });
    expect((await t.call('get', { name: 'a' }))['build']).toBeUndefined();
  });
});

describe('post.create (G5P4)', () => {
  it('the example of post.blocks: two files, off, running after enabled is set', async () => {
    const t = setup();
    const blocks = await t.call('blocks');
    expect((blocks['points'] as { point: string }[]).map((p) => p.point)).toEqual([
      'beforeBloom',
      'afterTonemap',
      'final',
    ]);
    const made = await t.call('create', { name: 'lines', point: 'final', glsl: POST_EXAMPLE });
    expect(made).toMatchObject({ name: 'lines', status: 'applied', errors: [], warnings: [] });
    expect(t.disk.get('lines.glsl')).toBe(POST_EXAMPLE);
    expect(t.json('lines')).toEqual({
      version: 1,
      id: 'lines',
      shader: 'lines.glsl',
      point: 'final',
      enabled: false,
    });
    expect(t.info('lines')!.on).toBe(false);
    t.params.set('post.lines.enabled', true); // as params.set
    const got = await t.call('get', { name: 'lines' });
    expect(got).toMatchObject({
      status: 'ok',
      problems: [],
      reads: [],
      live: { 'post.lines.enabled': true, 'post.lines.density': 240, 'post.lines.mix': 1 },
    });
    expect((got['params'] as unknown[])[1]).toEqual({
      name: 'strength',
      type: 'float',
      default: 0.35,
      min: 0,
      max: 1,
      doc: '0 = off, 1 = full.',
    });
    expect(await t.call('list')).toMatchObject({
      passes: [{ name: 'lines', status: 'ok', running: true, enabled: false, priority: 0 }],
    });
  });

  it('G5R S4: the text New Shader writes in post/ runs as a post shader', async () => {
    const t = setup();
    expect(
      await t.call('create', { name: 'n', point: 'final', glsl: DEFAULT_POST_GLSL }),
    ).toMatchObject({ status: 'applied', errors: [] });
  });

  it('G5R S7: a declared default outside its range is a warning, and the value the clamped one', async () => {
    const t = setup();
    const glsl = `/* rr-post
{"doc": "d", "params": {"gain": {"type": "float", "default": 5, "min": 0, "max": 1, "doc": "g"}}}
*/
vec3 post(vec3 color, vec2 uv, float gain) { return color * gain; }
`;
    const made = await t.call('create', { name: 'n', point: 'final', glsl });
    expect(made).toMatchObject({
      status: 'applied',
      errors: [],
      warnings: expect.arrayContaining([
        'param gain: declared default: out of range [0, 1] (the nearest value is used)',
      ]),
    });
    expect(t.params.values()['post.n.gain']).toBe(1);
  });

  it('never writes over a file, in any case of its name, nor one that appears meanwhile', async () => {
    const files = { 'a.post.json': pass('a'), 'lines.glsl': HALF };
    const t = setup(files);
    const refused = async (p: Record<string, unknown>) =>
      (await t.raw('create', { point: 'final', ...p })).error;
    expect(await refused({ name: 'A', glsl: HALF })).toMatchObject({ code: 'invalid' });
    expect(await refused({ name: 'b', shader: 'lines.glsl', glsl: POST_EXAMPLE })).toMatchObject({
      code: 'invalid',
      message: expect.stringMatching(/lines\.glsl already exists/),
    });
    t.race.edit = () => void t.disk.set('b.post.json', 'theirs');
    expect(await refused({ name: 'b', shader: 'lines.glsl' })).toMatchObject({ code: 'invalid' });
    expect(Object.fromEntries(t.disk)).toEqual({ ...files, 'b.post.json': 'theirs' });
  });

  it('checks everything first: nothing is written for a bad name, point, shader or value', async () => {
    const t = setup();
    const message = async (p: Record<string, unknown>) =>
      (await t.raw('create', { name: 'x', point: 'final', ...p })).error!.message;
    expect(await message({ name: '../x' })).toMatch(/letters, digits/);
    expect(await message({ point: 'late' })).toMatch(/point: expected one of/);
    expect(await message({})).toMatch(/post\/x\.glsl does not exist/);
    expect(await message({ glsl: 'vec3 post(vec3 color, vec2 uv) {\n return nope; }' })).toMatch(
      /post\/x\.glsl:2:\d+: /,
    );
    expect(await message({ glsl: POST_EXAMPLE, values: { strength: 3 } })).toMatch(
      /values\.strength/,
    );
    expect(await message({ shader: 'grade.glsl', glsl: HALF })).toMatch(/built-in slot/);
    expect(await message({ colour: 1 })).toMatch(/unknown key colour/);
    expect(t.disk.size).toBe(0);
  });

  it('a shader deleted outside is written again for the pass that still names it', async () => {
    const t = setup();
    await t.call('create', { name: 'a', point: 'final', shader: 'lines.glsl', glsl: POST_EXAMPLE });
    t.removed('lines.glsl');
    const test = { name: 'a', ops: [{ op: 'test', path: ['mix'] }] };
    expect(await t.call('apply', test)).toMatchObject({
      status: 'failed',
      errors: [expect.stringMatching(/the file is gone/)],
    });
    const again = { name: 'b', point: 'final', shader: 'lines.glsl', glsl: HALF };
    expect(await t.call('create', again)).toMatchObject({ status: 'applied', errors: [] });
    for (const name of ['a', 'b'])
      expect(await t.call('get', { name })).toMatchObject({ problems: [], params: [] });
  });

  it('the 17th file is refused', async () => {
    const files = Object.fromEntries(
      Array.from({ length: 16 }, (_, i) => [`p${i}.post.json`, pass(`p${i}`)]),
    );
    const t = setup({ ...files, 'lines.glsl': HALF });
    const r = await t.raw('create', { name: 'q', point: 'final', shader: 'lines.glsl' });
    expect(r.error).toMatchObject({ code: 'invalid', message: expect.stringMatching(/16/) });
  });
});

describe('post.apply / check / undo / redo (G5P4)', () => {
  const files = {
    'a.post.json': pass('a', { values: { strength: 0.5 } }),
    'lines.glsl': POST_EXAMPLE,
  };

  it('apply writes, tells the output and answers when it runs; undo and redo too', async () => {
    const t = setup(files);
    const r = await t.call('apply', {
      name: 'a',
      ops: [set(['values', 'strength'], 0.75), set(['point'], 'beforeBloom')],
      label: 'Stronger',
    });
    expect(r).toEqual({ status: 'applied', revision: 1, errors: [], warnings: [], opCount: 2 });
    expect(t.info('a')).toMatchObject({
      point: 'beforeBloom',
      values: { strength: 0.75 },
      on: true,
    });
    expect(await t.call('get', { name: 'a' })).toMatchObject({
      canUndo: true,
      undoLabel: 'Stronger',
      build: { status: 'applied', revision: 1, errors: [] },
    });
    expect(await t.call('undo', { name: 'a' })).toMatchObject({ status: 'applied' });
    expect(t.json('a')).toEqual(JSON.parse(files['a.post.json']));
    expect(t.info('a')).toMatchObject({ point: 'final', values: { strength: 0.5 } });
    await t.call('redo', { name: 'a' });
    expect(t.json('a')).toMatchObject({ point: 'beforeBloom' });
    expect((await t.raw('redo', { name: 'a' })).error).toMatchObject({ code: 'invalid' });
    expect(t.builds()).toBe(1); // no pipeline for any of it
  });

  it('check has the same answers and changes neither the files nor the output', async () => {
    const t = setup(files);
    // a `test` alone writes nothing, and its answer comes once the pass runs
    await t.call('apply', { name: 'a', ops: [{ op: 'test', path: ['mix'] }] });
    expect(t.disk.get('a.post.json')).toBe(files['a.post.json']);
    const before = [new Map(t.disk), JSON.stringify(t.info('a')), t.builds()];
    const check = (ops: unknown[]) => t.call('check', { name: 'a', ops });
    expect(await check([set(['enabled'], false)])).toEqual({ ok: true, errors: [], warnings: [] });
    expect(await check([set(['values', 'strength'], 9)])).toMatchObject({
      ok: false,
      errors: [expect.stringMatching(/^values\.strength: /)],
    });
    expect(await check([set(['values', 'nope'], 1)])).toMatchObject({ ok: false });
    expect(await check([set(['shader'], 'other.glsl')])).toMatchObject({
      ok: false,
      errors: [expect.stringMatching(/other\.glsl does not exist/)],
    });
    expect(await check([set(['id'], 'b')])).toMatchObject({ ok: false });
    expect(await check([{ op: 'remove', path: ['mix'] }])).toMatchObject({
      ok: false,
      errors: [expect.stringMatching(/^op 0 does not apply/)],
    });
    expect([new Map(t.disk), JSON.stringify(t.info('a')), t.builds()]).toEqual(before);
  });

  it('a result that does not check is answered failed / validate; ops are refused with their path', async () => {
    const t = setup(files);
    expect(await t.call('apply', { name: 'a', ops: [set(['mix'], 2)] })).toMatchObject({
      status: 'failed',
      stage: 'validate',
      opCount: 0,
    });
    const stale = await t.raw('apply', {
      name: 'a',
      ops: [{ op: 'test', path: ['values', 'strength'], value: 0.1 }, set(['mix'], 0.5)],
    });
    expect(stale.error).toMatchObject({ code: 'invalid', data: { path: ['ops', 0] } });
    expect((await t.raw('apply', { name: 'zz', ops: [set(['mix'], 1)] })).error).toMatchObject({
      message: expect.stringMatching(/post\.list shows a;/),
    });
    expect(t.disk.get('a.post.json')).toBe(files['a.post.json']);
  });

  it('an outside edit during the call is a conflict and stays; before the call it is a step', async () => {
    const t = setup(files);
    const theirs = pass('a', { values: { strength: 0.1 } });
    t.race.edit = () => void t.disk.set('a.post.json', theirs);
    const r = await t.raw('apply', { name: 'a', ops: [set(['mix'], 0.5)] });
    expect(r.error).toMatchObject({ code: 'busy', data: { reason: 'conflict' } });
    expect(t.disk.get('a.post.json')).toBe(theirs);
    t.race.edit = null;
    await t.call('apply', { name: 'a', ops: [set(['mix'], 0.5)] });
    expect(t.json('a')).toMatchObject({ mix: 0.5, values: { strength: 0.1 } });
    await t.call('undo', { name: 'a' });
    expect(await t.call('get', { name: 'a' })).toMatchObject({
      undoLabel: 'Changed outside the app',
      redoLabel: 'API post pass edit',
    });
  });

  it('what was wrong before the edit is a warning; the shader then fails the build', async () => {
    const t = setup(files);
    t.outside('lines.glsl', 'vec3 post(vec3 color, vec2 uv) { return nope; }\n');
    const r = await t.call('apply', { name: 'a', ops: [set(['priority'], 3)] });
    expect(r).toMatchObject({ status: 'failed', stage: 'build', opCount: 1 });
    expect(r['errors']).toEqual([expect.stringMatching(/^post\/lines\.glsl:1:\d+: /)]);
    expect(t.json('a')).toMatchObject({ priority: 3 });
    expect((await t.call('get', { name: 'a' }))['problems']).toEqual(r['errors']);
  });

  it('a file that is not valid is listed, not edited; an output without frames answers staged', async () => {
    const t = setup({ ...files, 'b.post.json': '{' }, { frames: false });
    expect(await t.call('list')).toMatchObject({
      passes: [{ name: 'a' }, { name: 'b', status: 'bad', problems: [expect.any(String)] }],
    });
    const bad = await t.raw('apply', { name: 'b', ops: [set(['mix'], 1)] });
    expect(bad.error).toMatchObject({ code: 'invalid' });
    expect(await t.call('apply', { name: 'a', ops: [set(['mix'], 0.5)] })).toMatchObject({
      status: 'staged',
    });
  });
});
