// M2e: material files in the player: the declaration of a material's GLSL goes through the
// export's shader table (the real compiler -> the output's record -> shaders.json -> the player's
// table compiler), and the output's own host/material-files.ts reads the exported files.
import { describe, expect, it, vi } from 'vitest';
import {
  createMaterials,
  frameMaterials,
  pendingMaterials,
  syncMaterials,
  watchMaterials,
} from '../../desktop/src/renderer/src/host/material-files';
import type { CompileRequest, CompileResponse } from '../../desktop/src/shared/compiler-protocol';
import { createTableCompiler, type ShaderTable } from './shader-compiler';
import { exportedFolder, exportedTable, fakeDevice } from './testing/exported';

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
    const table = await exportedTable([request]);
    const res: CompileResponse = await createTableCompiler(table, () => {}).compile(request);
    expect(res.result?.material?.params.map((p) => [p.name, p.type, p.offset, p.size])).toEqual([
      ['glow', 'float', 0, 1],
      ['tint', 'vec3', 1, 3],
    ]);
  });

  it('M3e1: "ui": "color" is in the table, reaches the player and changes nothing it draws', async () => {
    const marked = { ...request, code: TINT.replace('[1, 0, 0],', '[1, 0, 0], "ui": "color",') };
    /** The player's answer from a shaders.json written and read back. */
    const played = async (req: CompileRequest) => {
      const table = JSON.parse(JSON.stringify(await exportedTable([req]))) as ShaderTable;
      return (await createTableCompiler(table, () => {}).compile(req)).result!;
    };
    const plain = await played(request);
    const res = await played(marked);
    expect(res.material?.params.map((p) => p.ui)).toEqual([undefined, 'color']);
    expect(plain.material?.params.some((p) => 'ui' in p)).toBe(false);
    expect(res.wgsl).toBe(plain.wgsl);
  });

  it('an older export without it still answers', async () => {
    const table = withoutDeclaration(await exportedTable([request]));
    const res = await createTableCompiler(table, () => {}).compile(request);
    expect(res.result?.ok).toBe(true);
    expect(res.result).not.toHaveProperty('material');
  });
});

vi.stubGlobal('GPUBufferUsage', { VERTEX: 32, COPY_DST: 8, UNIFORM: 64, STORAGE: 128 });

/** The output's materials over an exported folder of `files` (`materials/...` -> text). */
function player(files: Record<string, string>, table: ShaderTable) {
  const problems: string[] = [];
  const { parts, compiler, missing } = exportedFolder(files, table);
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
    const p = player({ ...red, 'materials/tint.glsl': TINT }, await exportedTable([request]));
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

  it('M3e1: are drawn the same when the GLSL marks a param as a colour', async () => {
    const code = TINT.replace('[1, 0, 0],', '[1, 0, 0], "ui": "color",');
    const table = await exportedTable([{ ...request, code }]);
    const p = player({ ...red, 'materials/tint.glsl': code }, table);
    const [look] = await p.drawn(['red']);
    expect([...look!.values!.user!]).toEqual([
      ['glow', 0.5],
      ['tint', [0, 1, 0]],
    ]);
    expect(look!.declaration?.params[1]).toMatchObject({ name: 'tint', ui: 'color' });
    expect(p.problems).toEqual([]);
  });

  it('a default the export does not have is the built-in look without a problem', async () => {
    const p = player({}, {});
    const [look] = await p.drawn(['default']);
    expect(look).toMatchObject({ shader: null });
    expect(p.problems).toEqual([]);
  });
});
