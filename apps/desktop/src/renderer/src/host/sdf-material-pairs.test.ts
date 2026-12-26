// M4S: the pipelines of (SDF map file, material GLSL file), with the real shader compiler and a GPU
// that takes everything unless a test says otherwise. Plan f4-m4-materials.md V2, V3, V8, V9.
import { existsSync } from 'node:fs';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SURFACE_GLSL } from '@render-riff/features';
import type { Entity } from '@render-riff/scene';
import { testEntity } from '@render-riff/scene/src/test-builders';
import { loadShaderCompiler, wasmEntryPath } from '@render-riff/shader-compiler-wasm';
import type { CompileRequest, CompileResponse } from '../../../shared/compiler-protocol';
import { compileWith, fakeDevice, GPU_GLOBALS } from '../api/output/testing/shader-docs-kit';
import type { EditorDiagnostic } from '../editor/diagnostics';
import type { MeshMaterialSource } from '../stage3/scene/mesh-material-source';
import {
  createMergedDiagnostics,
  repeatDiagnosticsOf,
  setDiagnosticsOf,
} from './merged-diagnostics';
import {
  createSdfPairs,
  disposeSdfPairs,
  frameSdfPairs,
  MAX_SDF_MATERIAL_PAIRS,
  PAIR_KEEP_MS,
  pendingSdfPairs,
  sdfPairErrors,
  statsSdfPairs,
  usesSdfPair,
} from './sdf-material-pairs';

const SPHERE = 'float map(vec3 p) { return length(p) - 0.5; }\n';
const TINT = `/* rr-material
{"params": {"tint": {"type": "vec3", "default": [1, 0, 0], "doc": "Albedo."}}}
*/
Surface surface(Surface s, vec3 tint) { s.albedo = tint; return s; }
`;
const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
};

let sc: ReturnType<typeof loadShaderCompiler>;
beforeAll(() => {
  if (!existsSync(wasmEntryPath)) throw new Error('build the wasm first: npm run build:wasm');
  for (const [name, v] of Object.entries(GPU_GLOBALS)) vi.stubGlobal(name, v);
  sc = loadShaderCompiler(wasmEntryPath);
});

type Answer = Pick<CompileResponse, 'result' | 'hostError'>;

function setup() {
  const maps = new Map([['ball.glsl', SPHERE]]);
  const shaders = new Map([['tint.glsl', TINT]]);
  const materials: Record<string, string | null> = { plain: null, tint: 'tint.glsl' };
  const state = {
    device: fakeDevice() as GPUDevice | null,
    now: 0,
    scene: 0,
    materials: 0,
    entities: [] as Entity[],
    hidden: [] as Entity[],
  };
  const requests: CompileRequest[] = [];
  const real = compileWith(sc);
  const over: { answer: ((req: CompileRequest) => Promise<Answer> | null) | null } = {
    answer: null,
  };
  const shown = new Map<string, readonly EditorDiagnostic[]>();
  const merged = createMergedDiagnostics((id, list) => void shown.set(id, list));
  const released: string[] = [];
  const pairs = createSdfPairs({
    device: () => state.device,
    acquire: async () => state.device!,
    compile: async (req) => {
      requests.push(req);
      const answer = over.answer?.(req);
      return answer ? { ...(await real(req)), ...(await answer) } : real(req);
    },
    mapText: (map) => maps.get(map),
    shaderText: (shader) => shaders.get(shader),
    onDiagnostics: (source, id, list) => setDiagnosticsOf(merged, source, id, list),
    onReleased: (id) => void released.push(id),
    now: () => state.now,
  });
  const source: MeshMaterialSource = {
    revision: () => state.materials,
    of: (id) => ({ shader: materials[id] ?? null, values: {}, declaration: undefined }),
    waiting: () => false,
    pipeline: () => null,
  };
  const layer = (entities: Entity[]) => ({ version: 8 as const, entities });
  const frame = async (n = 1) => {
    for (let i = 0; i < n; i++) {
      const view = { scene: layer(state.entities), runtime: layer(state.hidden) };
      frameSdfPairs(pairs, { ...view, revision: state.scene }, source);
      await settle();
    }
  };
  return {
    ...{ pairs, maps, shaders, materials, state, requests, over, shown, merged, released, frame },
    place: (...list: Entity[]) => {
      state.entities = list;
      state.scene++;
    },
    messages: (id: string) => (shown.get(id) ?? []).map((d) => d.message),
    drawn: (map = 'ball.glsl', shader = 'tint.glsl') =>
      state.device && pairs.source.pipeline(map, shader, state.device),
  };
}

const sdf = (id: string, material?: string, map = 'ball.glsl', more = {}): Entity =>
  testEntity({
    ...{ id, name: id, role: 'sdf' },
    data: { map, size: [1, 1, 1], ...(material === undefined ? {} : { material }), ...more },
  });

describe('which pairs there are', () => {
  it('one per map and GLSL file; a material of values only, or none, compiles nothing', async () => {
    const t = setup();
    t.place(sdf('a'), sdf('b', 'plain'));
    await t.frame(3);
    expect(t.requests).toEqual([]);
    t.materials['twin'] = 'tint.glsl';
    t.place(sdf('a', 'tint'), sdf('b', 'twin', 'ball.glsl', { enabled: false }));
    await t.frame(3);
    expect(t.requests.map((r) => r.fragmentId)).toEqual(['sdfMaterial:ball:tint']);
    expect(statsSdfPairs(t.pairs)).toMatchObject({ builds: 1, over: null });
    expect(t.drawn()).not.toBeNull();
    expect(t.pairs.source.live('ball.glsl', 'tint.glsl')?.declaration?.params).toMatchObject([
      { name: 'tint', offset: 0 },
    ]);
    // the runtime layer counts, and a material that gets a GLSL file
    t.materials['plain'] = 'tint.glsl';
    t.maps.set('cube.glsl', SPHERE);
    t.state.hidden = [sdf('c', 'plain', 'cube.glsl')];
    t.state.materials++;
    await t.frame(3);
    expect(t.drawn('cube.glsl')).not.toBeNull();
    expect(t.requests).toHaveLength(2);
  });

  it('waits until both files run a text, and says so to an export', async () => {
    const t = setup();
    t.shaders.clear();
    t.place(sdf('a', 'tint'));
    await t.frame(2);
    expect(t.requests).toEqual([]);
    expect(pendingSdfPairs(t.pairs)).toEqual([]); // (the file itself is what is pending)
    t.shaders.set('tint.glsl', TINT);
    expect(pendingSdfPairs(t.pairs)).toEqual(['ball.glsl with tint.glsl']);
    expect(pendingSdfPairs(t.pairs, 'other.glsl')).toEqual([]);
    await t.frame(2);
    expect(pendingSdfPairs(t.pairs)).toEqual([]);
    expect(usesSdfPair(t.pairs, 'sdfMaterial:ball:tint')).toBe(true);
  });

  it('an unused one goes after a while, not at once', async () => {
    const t = setup();
    t.place(sdf('a', 'tint'));
    await t.frame(3);
    t.place(sdf('a'));
    await t.frame();
    expect(usesSdfPair(t.pairs, 'sdfMaterial:ball:tint')).toBe(false);
    t.state.now = PAIR_KEEP_MS - 1;
    t.place(sdf('a', 'tint'));
    await t.frame(2);
    expect(t.requests).toHaveLength(1); // back in time: not built again
    t.place(sdf('a'));
    await t.frame();
    t.state.now += PAIR_KEEP_MS;
    await t.frame();
    expect(t.released).toEqual(['sdfMaterial:ball:tint']);
    expect(statsSdfPairs(t.pairs).pairs).toEqual([]);
    expect(t.pairs.source.live('ball.glsl', 'tint.glsl')).toBeNull();
  });

  it(`at most ${MAX_SDF_MATERIAL_PAIRS}: the others are named in one diagnostic, and get the room later`, async () => {
    const t = setup();
    const all = Array.from({ length: MAX_SDF_MATERIAL_PAIRS + 2 }, (_, i) => {
      t.maps.set(`m${i}.glsl`, SPHERE);
      return sdf(`e${i}`, 'tint', `m${i}.glsl`);
    });
    t.place(...all);
    await t.frame(MAX_SDF_MATERIAL_PAIRS * 3);
    expect(t.requests).toHaveLength(MAX_SDF_MATERIAL_PAIRS);
    expect(t.messages('material.tint')).toEqual([
      expect.stringMatching(/too many SDF map files.*m32\.glsl.*limit 32/),
    ]);
    // an unused pair makes room at once
    t.place(...all.slice(2));
    await t.frame(8);
    expect(t.messages('material.tint')).toEqual([]);
    expect(t.drawn('m33.glsl')).not.toBeNull();
  }, 30_000);
});

describe('a text changes', () => {
  it('builds again, one pair after the other; the old pipeline draws until the new one swaps', async () => {
    const t = setup();
    for (let i = 0; i < 4; i++) t.maps.set(`m${i}.glsl`, SPHERE);
    t.place(...[0, 1, 2, 3].map((i) => sdf(`e${i}`, 'tint', `m${i}.glsl`)));
    let open = 0;
    let most = 0;
    t.over.answer = () => {
      most = Math.max(most, ++open);
      return null;
    };
    const frames = async () => {
      for (let i = 0; i < 10; i++) {
        open = 0;
        await t.frame();
      }
    };
    await frames();
    const before = t.drawn('m0.glsl');
    expect(before).not.toBeNull();
    t.shaders.set('tint.glsl', TINT.replace('= tint', '= tint * 0.5'));
    await t.frame();
    expect(t.drawn('m0.glsl')).toBe(before);
    await frames();
    expect(t.drawn('m0.glsl')).not.toBe(before);
    expect(t.requests).toHaveLength(8);
    expect(most).toBe(1);
    // requests never go back in revision (main refuses an older one)
    const revisions = t.requests.map((r) => r.revision);
    expect(revisions).toEqual([...revisions].sort((a, b) => a - b));
  });

  it('typing faster than it compiles: the old answer is dropped, the newest text wins', async () => {
    const t = setup();
    t.place(sdf('a', 'tint'));
    let release = () => {};
    const slow = new Promise<void>((r) => (release = r));
    t.over.answer = (req) =>
      t.requests.length === 1 ? slow.then(async () => compileWith(sc)(req)) : null;
    await t.frame();
    t.shaders.set('tint.glsl', `${TINT}// newer\n`);
    await t.frame(2);
    release();
    await t.frame(2);
    expect(t.requests).toHaveLength(2);
    expect(t.requests[1]!.code).toContain('// newer');
    expect(t.pairs.source.live('ball.glsl', 'tint.glsl')).toMatchObject({
      revision: t.requests[1]!.revision,
    });
  });
});

describe('errors (V8)', () => {
  const badTogether = (req: CompileRequest) =>
    req.fragmentId.startsWith('sdfMaterial:') && req.code.includes('BAD');
  const errorIn = (fragmentId: string, from: number) => async (): Promise<Answer> => ({
    hostError: null,
    result: {
      ...{ ok: false, wgsl: null, map: [], assembledGlsl: '', fragments: [] },
      diagnostics: [
        {
          stage: 'parse',
          message: 'clash',
          location: { fragmentId, utf16: { start: from, end: from + 3 } },
        },
      ],
    } as never,
  });

  it('is shown in its file, keeps the last good pipeline, outlives the file`s own success, goes when fixed', async () => {
    const t = setup();
    t.place(sdf('a', 'tint'));
    await t.frame(3);
    const good = t.drawn();
    const text = `${TINT}// BAD\n`;
    t.over.answer = (req) =>
      badTogether(req) ? errorIn('material.tint', text.indexOf('Surface surface'))() : null;
    t.shaders.set('tint.glsl', text);
    await t.frame(3);
    expect(t.drawn()).toBe(good);
    expect(t.messages('material.tint')).toEqual(['clash (together with sketches/sdf/ball.glsl)']);
    expect(t.shown.get('material.tint')![0]!.position).toEqual({ line: 4, col: 1 });
    expect(t.messages('sdf.ball')).toEqual([]);
    expect(sdfPairErrors(t.pairs, 'tint.glsl')).toHaveLength(1);
    // the mesh compile of the same file succeeds: its list is empty, the pair's stays
    setDiagnosticsOf(t.merged, '', 'material.tint', []);
    expect(t.messages('material.tint')).toHaveLength(1);
    t.shown.set('material.tint', []); // the editor took the answer to its apply for the whole list
    repeatDiagnosticsOf(t.merged, 'material.tint');
    expect(t.messages('material.tint')).toHaveLength(1);
    await t.frame(5);
    expect(t.requests).toHaveLength(2); // not tried again until a text changes
    // nothing uses it: it says nothing; used again, it does
    t.place(sdf('a'));
    await t.frame();
    expect(t.messages('material.tint')).toEqual([]);
    t.place(sdf('a', 'tint'));
    await t.frame();
    expect(t.messages('material.tint')).toHaveLength(1);
    t.shaders.set('tint.glsl', TINT);
    await t.frame(3);
    expect(t.messages('material.tint')).toEqual([]);
    expect(t.drawn()).not.toBe(good);
  });

  it('one in the map file goes to the map file', async () => {
    const t = setup();
    t.maps.set('ball.glsl', `// BAD\n${SPHERE}`);
    t.over.answer = (req) => (badTogether(req) ? errorIn('map', 7)() : null);
    t.place(sdf('a', 'tint'));
    await t.frame(2);
    expect(t.messages('sdf.ball')).toEqual(['clash (together with materials/tint.glsl)']);
    expect(t.shown.get('sdf.ball')![0]!.position).toEqual({ line: 2, col: 1 });
    expect(t.messages('material.tint')).toEqual([]);
    expect(t.drawn()).toBeNull(); // the map's own pipeline draws
  });

  it('a real clash of the two files is found and placed by the compiler', async () => {
    const t = setup();
    // each file is right by itself; a name only a macro call declares is not told apart
    const macro = '#define WOB(n) float n(float x) { return x; }\nWOB(wobble)\n';
    t.maps.set('ball.glsl', macro + SPHERE);
    t.shaders.set('tint.glsl', TINT + macro);
    t.place(sdf('a', 'tint'));
    await t.frame(2);
    expect(t.messages('sdf.ball')).toEqual([]);
    // (naga places it at the #define)
    expect(t.shown.get('material.tint')).toMatchObject([
      {
        path: 'materials/tint.glsl',
        message: expect.stringMatching(/already defined/),
        position: { line: 5 },
      },
    ]);
  });

  it('M4T: a GLSL file that reads a texture or vUv: one diagnostic, drawn as the map file until it does not', async () => {
    const t = setup();
    const mask = `/* rr-material
{"params": {}, "textures": {"mask": {"doc": "Where."}}}
*/
Surface surface(Surface s) { s.albedo *= tex_mask(vUv).r + tex_mask(vUv * 2.0).r; return s; }
`;
    t.place(sdf('a', 'tint'));
    for (const text of [mask, 'Surface surface(Surface s) { s.albedo.rg = vUv; return s; }']) {
      t.shaders.set('tint.glsl', text);
      await t.frame(3);
      expect(t.messages('material.tint')).toEqual([
        expect.stringMatching(/^textures and vUv work on meshes only.*together with .*ball\.glsl/),
      ]);
      expect(t.drawn()).toBeNull();
      expect(pendingSdfPairs(t.pairs)).toEqual([]);
    }
    t.shaders.set('tint.glsl', TINT);
    await t.frame(3);
    expect(t.messages('material.tint')).toEqual([]);
    expect(t.drawn()).not.toBeNull();
  });

  it('the compiler host is down: tried again after a while; the diagnostic goes', async () => {
    const t = setup();
    t.over.answer = async () => ({ result: null, hostError: 'gone' });
    t.place(sdf('a', 'tint'));
    await t.frame(3);
    expect(t.requests).toHaveLength(1);
    expect(t.messages('material.tint')[0]).toMatch(/^compiler host: gone/);
    expect(pendingSdfPairs(t.pairs)).toEqual([]);
    t.over.answer = null;
    t.state.now = 1000;
    await t.frame(3);
    expect(t.drawn()).not.toBeNull();
    expect(t.messages('material.tint')).toEqual([]);
  });
});

describe('the device', () => {
  it('another one: built again there', async () => {
    const t = setup();
    t.place(sdf('a', 'tint'));
    await t.frame(3);
    t.state.device = null;
    await t.frame(2);
    expect(t.requests).toHaveLength(1);
    t.state.device = fakeDevice();
    expect(t.drawn()).toBeNull();
    await t.frame(3);
    expect(t.drawn()).not.toBeNull();
    expect(t.requests).toHaveLength(2);
  });

  it('dispose ends everything', async () => {
    const t = setup();
    t.place(sdf('a', 'tint'));
    await t.frame(3);
    disposeSdfPairs(t.pairs);
    await t.frame(2);
    expect(t.requests).toHaveLength(1);
    expect(t.drawn()).toBeNull();
  });
});

it('the default surface GLSL makes a pair too', async () => {
  const t = setup();
  t.shaders.set('tint.glsl', DEFAULT_SURFACE_GLSL);
  t.place(sdf('a', 'tint'));
  await t.frame(3);
  expect(t.messages('material.tint')).toEqual([]);
  expect(t.drawn()).not.toBeNull();
});
