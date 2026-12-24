// G5P7: the post passes of an export: the declaration of a pass's GLSL (params, `reads`) goes
// through the shader table, and the output's own host/post-passes.ts runs the exported files.
import { describe, expect, it, vi } from 'vitest';
import {
  addGraphPass,
  createRenderGraph,
  graphPasses,
  isGraphPassEnabled,
} from '@render-riff/render-graph';
import type { CompileRequest } from '../../desktop/src/shared/compiler-protocol';
import { createPostParams } from '../../desktop/src/renderer/src/host/post-params';
import {
  createPostPasses,
  framePostPasses,
  pendingPostPasses,
  statsPostPasses,
  watchPostPasses,
} from '../../desktop/src/renderer/src/host/post-passes';
import { createTableCompiler, type ShaderTable } from './shader-compiler';
import { exportedFolder, exportedTable, fakeDevice } from './testing/exported';

vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
vi.stubGlobal('GPUBufferUsage', { VERTEX: 32, COPY_DST: 8, UNIFORM: 64, STORAGE: 128 });
vi.stubGlobal('GPUTextureUsage', { COPY_DST: 2, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 });

const TRAIL = `/* rr-post
{"doc": "A trail.", "reads": ["prev"],
 "params": {"keep": {"type": "float", "default": 0.5, "min": 0, "max": 1, "doc": "Share kept."}}}
*/
vec3 post(vec3 color, vec2 uv, float keep) {
    return max(color, rrPrevLod(uv, 0.0).rgb * keep);
}
`;
const HALF = 'vec3 post(vec3 color, vec2 uv) { return color * 0.5; }\n';
const request = (name: string, code: string): CompileRequest => ({
  sketchPath: `post/${name}.glsl`,
  fragmentId: `post.${name}`,
  code,
  revision: 1,
});
const trail = request('trail', TRAIL);
const table = () => exportedTable([trail, request('half', HALF)]);

const json = (id: string, rest: object) =>
  JSON.stringify({ version: 1, id, shader: `${id}.glsl`, point: 'final', ...rest });
const FILES = {
  'post/trail.post.json': json('trail', { point: 'beforeBloom', values: { keep: 0.9 } }),
  'post/trail.glsl': TRAIL,
  'post/half.post.json': json('half', { enabled: false }),
  'post/half.glsl': HALF,
};

/** The output's passes over the exported folder, run until the start screen would go. */
async function player(files: Record<string, string>, shaders: ShaderTable) {
  const { parts, compiler, missing } = exportedFolder(files, shaders);
  const problems: string[] = [];
  const graph = createRenderGraph({ queues: ['post'] });
  for (const name of ['fullPass.scene', 'fullPass.post', 'gradeUser'])
    addGraphPass(graph, { name, queue: 'post' });
  const self = createPostPasses({
    device: () => fakeDevice,
    acquire: async () => fakeDevice,
    compile: (r) => compiler.compile(r),
    onDiagnostics: (_id, list) => problems.push(...list.map((x) => x.message)),
    sketch: parts.sketch,
    ready: async () => {},
    hasSource: () => false,
    appliedText: () => undefined,
    onAutoApplied: () => {},
    params: createPostParams(),
    graph: () => graph,
  });
  watchPostPasses(self);
  expect(pendingPostPasses(self)).toEqual(['post/']); // the start screen waits from the start
  await vi.waitFor(() => {
    framePostPasses(self);
    expect(pendingPostPasses(self)).toEqual([]);
  });
  framePostPasses(self);
  const running = graphPasses(graph)
    .map((p) => p.name)
    .filter((n) => n.startsWith('post:') && isGraphPassEnabled(graph, n));
  return { self, running, problems, missing };
}

describe('the exported post passes', () => {
  it('the declaration reaches the player: params with offsets, what it reads', async () => {
    const shaders = await table();
    const res = await createTableCompiler(shaders, () => {}).compile(trail);
    expect(res.result?.post?.reads).toEqual(['prev']);
    expect(res.result?.post?.params.map((p) => [p.name, p.type, p.offset])).toEqual([
      ['keep', 'float', 0],
    ]);
  });

  it('run with the values of their files; one that is off is compiled and waits', async () => {
    const p = await player(FILES, await table());
    expect(p.running).toEqual(['post:trail']);
    const [half, first] = statsPostPasses(p.self).passes;
    expect(first).toMatchObject({ id: 'trail', on: true, values: { keep: 0.9, mix: 1 } });
    expect(first!.declaration?.reads).toEqual(['prev']);
    expect(half).toMatchObject({ id: 'half', on: false, values: { enabled: false } });
    expect(statsPostPasses(p.self).builds).toBe(2);
    expect(p.problems).toEqual([]);
    expect(p.missing).toEqual([]);
  });

  it('a shader the table lacks: named, its pass is left out, the others run and nothing waits', async () => {
    const files = { ...FILES, 'post/half.post.json': json('half', {}) };
    const p = await player(files, await exportedTable([request('half', HALF)]));
    expect(p.running).toEqual(['post:half']);
    expect(p.missing).toEqual(['slot/post.trail']);
    expect(p.problems.join()).toContain('slot/post.trail');
  });

  it('a GLSL file the server does not have: the same', async () => {
    const files: Record<string, string> = { ...FILES, 'post/half.post.json': json('half', {}) };
    delete files['post/trail.glsl'];
    const p = await player(files, await table());
    expect(p.running).toEqual(['post:half']);
    expect(p.problems).toHaveLength(1);
  });

  it('an export without post/ adds nothing', async () => {
    const p = await player({}, {});
    expect(p.running).toEqual([]);
    expect(p.problems).toEqual([]);
  });
});
