// M2e: material files in the player: the declaration of a material's GLSL goes through the
// export's shader table (the real compiler -> the output's record -> shaders.json -> the player's
// table compiler), and the output's own host/material-files.ts reads the exported files.
import { describe, expect, it, vi } from 'vitest';
import { loadShaderCompiler } from '@render-riff/shader-compiler-wasm';
import {
  createCompileRecord,
  recordingCompile,
  shaderTableOf,
} from '../../desktop/src/renderer/src/host/engine-service/compile-record';
import {
  createMaterials,
  frameMaterials,
  pendingMaterials,
  syncMaterials,
  watchMaterials,
} from '../../desktop/src/renderer/src/host/material-files';
import { createCompileService } from '../../desktop/src/utility/compile-service';
import type { CompileRequest, CompileResponse } from '../../desktop/src/shared/compiler-protocol';
import type { ExportFileKind } from '../../desktop/src/shared/export/manifest';
import { createTableCompiler, parseShaderTable, type ShaderTable } from './shader-compiler';
import { createWebParts } from './web-parts';

const TINT = `/* rr-material
{"doc": "One colour.",
 "params": {
   "glow": {"type": "float", "default": 0.5, "doc": "Added light.", "min": 0},
   "tint": {"type": "vec3", "default": [1, 0, 0], "doc": "Albedo."}}}
*/
Surface surface(Surface s, float glow, vec3 tint) {
    s.albedo = tint;
    s.emissive += vec3(glow);
    return s;
}
`;
const request: CompileRequest = {
  sketchPath: 'materials/tint.glsl',
  fragmentId: 'material.tint',
  code: TINT,
  revision: 3,
};

/** `shaders.json` as the app writes it after the output compiled `TINT`. */
async function exportedTable(): Promise<ShaderTable> {
  const service = createCompileService(() => loadShaderCompiler());
  const rec = createCompileRecord();
  const compile = recordingCompile(rec, async (r) => {
    const m = service.handle({ id: 1, fragmentId: r.fragmentId, code: r.code });
    if (m.type !== 'result') throw new Error(JSON.stringify(m));
    return {
      sketchPath: r.sketchPath,
      fragmentId: r.fragmentId,
      revision: r.revision,
      result: m.result,
      hostError: null,
      timing: { convertMs: 0, utilityRoundTripMs: 0, ipcRoundTripMs: 0 },
      wasmLoads: 1,
    };
  });
  const res = await compile(request);
  expect(res.result?.diagnostics).toEqual([]);
  return parseShaderTable(JSON.parse(JSON.stringify(await shaderTableOf(rec))))!;
}

const withoutDeclaration = (t: ShaderTable): ShaderTable =>
  Object.fromEntries(
    Object.entries(t).map(([k, e]) => {
      const old = { ...e };
      delete old.material;
      return [k, old];
    }),
  );

describe('the declaration in the shader table', () => {
  it('reaches the player with the params and their offsets', async () => {
    const table = await exportedTable();
    const res: CompileResponse = await createTableCompiler(table, () => {}).compile(request);
    expect(res.result?.material?.params.map((p) => [p.name, p.type, p.offset, p.size])).toEqual([
      ['glow', 'float', 0, 1],
      ['tint', 'vec3', 1, 3],
    ]);
  });

  it('an older export without it still answers', async () => {
    const table = withoutDeclaration(await exportedTable());
    const res = await createTableCompiler(table, () => {}).compile(request);
    expect(res.result?.ok).toBe(true);
    expect(res.result).not.toHaveProperty('material');
  });
});

vi.stubGlobal('GPUBufferUsage', { VERTEX: 32, COPY_DST: 8, UNIFORM: 64, STORAGE: 128 });

const fakeDevice = {
  pushErrorScope: () => {},
  popErrorScope: async () => null,
  createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
  createBindGroupLayout: () => ({}),
  createPipelineLayout: () => ({}),
  createRenderPipelineAsync: async () => ({}),
} as unknown as GPUDevice;

/** The output's materials over an exported folder of `files` (`materials/...` -> text). */
function player(files: Record<string, string>, table: ShaderTable) {
  const problems: string[] = [];
  const missing: string[] = [];
  const parts = createWebParts(
    './',
    {
      scene: 'main',
      files: Object.keys(files).map((path) => ({
        path,
        kind: 'material' as ExportFileKind,
        hash: 'h',
        bytes: 1,
      })),
      resolution: '1080p',
      limits: {},
      functionFiles: {},
      scripts: [],
      fallback: null,
    },
    async (url) => {
      const text = files[url.replace('./', '')];
      return {
        ok: text !== undefined,
        status: text === undefined ? 404 : 200,
        text: async () => text!,
      };
    },
  );
  const compiler = createTableCompiler(table, (m) => missing.push(m.shader));
  const m = createMaterials({
    device: () => fakeDevice,
    acquire: async () => fakeDevice,
    compile: (r) => compiler.compile(r),
    onDiagnostics: (_id, list) => problems.push(...list.map((x) => x.message)),
    sketch: parts.sketch,
    ready: async () => {},
    hasSource: () => false,
    appliedText: () => undefined,
    onAutoApplied: () => {},
  });
  watchMaterials(m);
  /** What the start screen waits for, then the look of `id`. */
  const drawn = async (ids: string[]) => {
    syncMaterials(m, ids);
    expect(pendingMaterials(m, ids)).not.toEqual([]);
    await vi.waitFor(() => {
      frameMaterials(m);
      expect(pendingMaterials(m, ids)).toEqual([]);
    });
    frameMaterials(m);
    return ids.map((id) => m.source.of(id));
  };
  return { drawn, problems, missing };
}

describe('the exported material files', () => {
  const red = {
    'materials/red.material.json': JSON.stringify({
      version: 1,
      id: 'red',
      shader: 'tint.glsl',
      values: { tint: [0, 1, 0], roughness: 0.3 },
    }),
  };

  it('are read, compiled from the table and drawn with the file values', async () => {
    const p = player({ ...red, 'materials/tint.glsl': TINT }, await exportedTable());
    const [look] = await p.drawn(['red']);
    expect(look).toMatchObject({
      shader: 'tint.glsl',
      values: { roughness: 0.3 },
    });
    expect([...look!.values!.user!]).toEqual([
      ['glow', 0.5],
      ['tint', [0, 1, 0]],
    ]);
    expect(look!.declaration?.params).toHaveLength(2);
    expect(p.problems).toEqual([]);
    expect(p.missing).toEqual([]);
  });

  it('a default the export does not have is the built-in look without a problem', async () => {
    const p = player({}, {});
    const [look] = await p.drawn(['default']);
    expect(look).toMatchObject({ shader: null });
    expect(p.problems).toEqual([]);
  });
});
