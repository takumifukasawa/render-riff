// M2d: `material.*` over the running materials (host/material-files.ts, fake GPU) with the real shader
// compiler and a folder in memory. The shared rules (conflicts, staged, refused ops) are in post.test.ts.
import { existsSync } from 'node:fs';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { sceneMaterialIds, type Entity } from '@render-riff/scene';
import { testEntity } from '@render-riff/scene/src/test-builders';
import { loadShaderCompiler, wasmEntryPath } from '@render-riff/shader-compiler-wasm';
import { DEFAULT_SURFACE_GLSL } from '@render-riff/features';
import { MATERIAL_API_METHODS, MATERIAL_EXAMPLE } from '../../../../shared/api/methods-material';
import {
  changedMaterialFile,
  createMaterials,
  frameMaterials,
  statsMaterials,
  syncMaterials,
  watchMaterials,
} from '../../host/material-files';
import type { MaterialsReport } from '../../host/protocol/material-report';
import { MAX_FOLDER_FILES } from '../../../../shared/ipc-validation';
import { createApiHandlerRegistry } from 'app-mcp-bridge/window';
import { createMaterialDocs, registerOutputMaterialHandlers } from './material';
import {
  compileWith,
  createDocDisk,
  docCaller,
  fakeDevice,
  GPU_GLOBALS,
  setOp as set,
} from './testing/shader-docs-kit';

const TINT = `/* rr-material
{"params": {"tint": {"type": "vec3", "default": [1, 0, 0], "doc": "Albedo.", "min": 0, "max": 1}}}
*/
Surface surface(Surface s, vec3 tint) {
    s.albedo = tint;
    return s;
}
`;
const file = (id: string, rest: Record<string, unknown> = {}) =>
  `${JSON.stringify({ version: 1, id, ...rest }, null, 2)}\n`;
const mesh = (id: string, material?: string): Entity =>
  testEntity({
    id,
    name: id.toUpperCase(),
    role: 'mesh',
    sub: 'cube',
    data: material === undefined ? {} : { material },
  });

let sc: ReturnType<typeof loadShaderCompiler>;
beforeAll(() => {
  if (!existsSync(wasmEntryPath)) throw new Error('build the wasm first: npm run build:wasm');
  for (const [name, v] of Object.entries(GPU_GLOBALS)) vi.stubGlobal(name, v);
  sc = loadShaderCompiler(wasmEntryPath);
});

function setup(files: Record<string, string> = {}, entities: Entity[] = []) {
  const { disk, race, unreadable, sketch } = createDocDisk(files);
  const compile = compileWith(sc);
  const device = fakeDevice();
  const reports: MaterialsReport[] = [];
  const m = createMaterials({
    device: () => device,
    acquire: async () => device,
    compile,
    onDiagnostics: () => {},
    sketch,
    ready: async () => {},
    hasSource: () => false,
    appliedText: () => undefined,
    onChange: (now) => void reports.push(now),
  });
  watchMaterials(m);
  const scene = { entities };
  const place = (...list: Entity[]) => {
    scene.entities = list;
    syncMaterials(m, sceneMaterialIds(list));
  };
  place(...entities);
  const docs = createMaterialDocs({
    sketch,
    compile,
    materials: () => m,
    entities: () => scene.entities,
    waitMs: 300,
  });
  const reg = createApiHandlerRegistry('output');
  registerOutputMaterialHandlers(reg, () => docs);
  return {
    ...docCaller(reg, 'material', () => frameMaterials(m)),
    disk,
    race,
    unreadable,
    place,
    outside: (name: string, text: string) => {
      disk.set(name, text);
      changedMaterialFile(m, name, text);
    },
    drawn: (id: string) => m.source.of(id),
    /** What the editor is told at the next frame. */
    project: () => {
      frameMaterials(m);
      return reports.at(-1)?.project;
    },
    builds: () => statsMaterials(m).builds,
    json: (id: string) => JSON.parse(disk.get(`${id}.material.json`)!) as Record<string, unknown>,
  };
}

describe('material.create (M2d)', () => {
  it('M3e1: get tells which declared param is a colour, and only of that one', async () => {
    const t = setup();
    const glsl = `/* rr-material
{"params": {
  "ink": {"type": "vec3", "default": [1, 0, 0], "doc": "Ink.", "ui": "color"},
  "dir": {"type": "vec3", "default": [0, 1, 0], "doc": "Direction."}}}
*/
Surface surface(Surface s, vec3 ink, vec3 dir) { s.albedo = ink * dir; return s; }
`;
    await t.call('create', { name: 'ink', glsl });
    expect((await t.call('get', { name: 'ink' }))['params']).toEqual([
      { name: 'ink', type: 'vec3', default: [1, 0, 0], doc: 'Ink.', ui: 'color' },
      { name: 'dir', type: 'vec3', default: [0, 1, 0], doc: 'Direction.' },
    ]);
  });

  it('M4T: textures: create, get and apply; a name nobody declares and a bad file name are refused', async () => {
    const t = setup();
    const glsl = `/* rr-material
{"params": {}, "textures": {"mask": {"doc": "Where.", "colorSpace": "linear"}}}
*/
Surface surface(Surface s) { s.albedo *= tex_mask(vUv).r; return s; }
`;
    const textures = { color: 'a.png', mask: 'm.png' };
    await t.call('create', { name: 'wall', glsl, textures, values: { uvScale: [2, 2] } });
    expect(t.json('wall')).toMatchObject({ textures, values: { uvScale: [2, 2] } });
    expect((await t.call('get', { name: 'wall' }))['textures']).toEqual([
      { name: 'mask', doc: 'Where.', colorSpace: 'linear' },
    ]);
    await t.call('apply', { name: 'wall', ops: [set(['textures', 'roughness'], 'r.webp')] });
    expect(t.json('wall')['textures']).toEqual({ ...textures, roughness: 'r.webp' });
    const before = t.disk.get('wall.material.json');
    for (const [name, value, why] of [
      ['msak', 'm.png', /msak/],
      ['color', '../a.png', /color/],
    ] as const)
      expect(
        await t.call('apply', { name: 'wall', ops: [set(['textures', name], value)] }),
      ).toMatchObject({ status: 'failed', errors: [expect.stringMatching(why)] });
    expect(t.disk.get('wall.material.json')).toBe(before);
  });

  it('the example of its description: two files, stored until a mesh names it, listed at once', async () => {
    const t = setup();
    const made = await t.call('create', {
      name: 'stripes',
      glsl: MATERIAL_EXAMPLE,
      values: { width: 0.2, color: [1, 0, 0] },
    });
    expect(made).toMatchObject({ name: 'stripes', status: 'stored', errors: [], warnings: [] });
    expect(t.disk.get('stripes.glsl')).toBe(MATERIAL_EXAMPLE);
    expect(t.disk.get('stripes.material.json')).not.toContain('emissiveIntensity');
    expect(t.json('stripes')).toMatchObject({ id: 'stripes', shader: 'stripes.glsl' });
    expect(t.project()).toEqual(['stripes']);
    // the params are known although nothing draws with it
    expect(await t.call('get', { name: 'stripes' })).toMatchObject({
      status: 'ok',
      state: 'unused',
      problems: [],
      params: [{ name: 'width', type: 'float', default: 0.1, min: 0.001, unit: 'm' }],
      values: {
        ...{ color: [1, 0, 0], roughness: 0.5, metallic: 0 },
        ...{ emissive: [0, 0, 0], emissiveIntensity: 1, width: 0.2 },
      },
      meshCount: 0,
      meshes: [],
    });
    t.place(mesh('a', 'stripes'), mesh('b'));
    const test = { name: 'stripes', ops: [{ op: 'test', path: ['values', 'width'], value: 0.2 }] };
    expect(await t.call('apply', test)).toMatchObject({ status: 'applied', revision: 1 });
    expect(await t.call('list')).toMatchObject({
      materials: [{ name: 'stripes', state: 'ready', meshCount: 1, shader: 'stripes.glsl' }],
    });
    expect((await t.call('get', { name: 'stripes' }))['meshes']).toEqual([{ id: 'a', name: 'A' }]);
  });

  it('a mesh that already names it: the answer comes when it is drawn; `default` is every mesh`s', async () => {
    const t = setup({}, [mesh('a', 'late'), mesh('b')]);
    const made = await t.call('create', { name: 'late', glsl: TINT });
    expect(made).toMatchObject({ status: 'applied', revision: 1, errors: [] });
    expect(t.drawn('late').shader).toBe('late.glsl');
    const plain = await t.call('create', { name: 'default', values: { roughness: 0.1 } });
    expect(plain).toMatchObject({ status: 'applied', revision: null });
    expect(t.json('default')).toEqual({ version: 1, id: 'default', values: { roughness: 0.1 } });
    expect(t.drawn('default').values).toMatchObject({ roughness: 0.1 });
    expect(await t.call('get', { name: 'default' })).toMatchObject({
      params: [],
      state: 'ready',
      meshes: [{ id: 'b' }],
    });
    expect(t.project()).toEqual(['default', 'late']);
  });

  it('M4S: SDF objects that name it are listed apart; one without a material uses none', async () => {
    const sdf = (id: string, data: Record<string, unknown> = {}): Entity =>
      testEntity({ id, name: id, role: 'sdf', data: { map: 'm.glsl', size: [1, 1, 1], ...data } });
    const t = setup({}, [mesh('a', 'gold'), sdf('s', { material: 'gold' }), sdf('plain')]);
    await t.call('create', { name: 'gold' });
    await t.call('create', { name: 'default' });
    expect(await t.call('get', { name: 'gold' })).toMatchObject({
      ...{ meshCount: 1, sdfCount: 1 },
      ...{ meshes: [{ id: 'a' }], sdfs: [{ id: 's', name: 's' }] },
    });
    expect(await t.call('get', { name: 'default' })).toMatchObject({ meshCount: 0, sdfCount: 0 });
  });

  it('nothing is written for a bad name, shader or value, a taken name, a full folder', async () => {
    const t = setup({ 'a.material.json': file('a') });
    const message = async (p: Record<string, unknown>) =>
      (await t.raw('create', { name: 'x', ...p })).error!.message;
    expect(await message({ name: '../x' })).toMatch(/letters, digits/);
    expect(await message({ name: 'A' })).toMatch(/already exists/);
    expect(await message({ shader: 'x.glsl' })).toMatch(/materials\/x\.glsl does not exist/);
    expect(await message({ glsl: 'Surface surface(Surface s) {\n return nope; }' })).toMatch(
      /materials\/x\.glsl:2:\d+: /,
    );
    expect(await message({ glsl: TINT, values: { tint: [2, 0, 0] } })).toMatch(/values\.tint/);
    expect(await message({ values: { tint: [1, 0, 0] } })).toMatch(/no such param/);
    expect(await message({ color: [1, 0, 0] })).toMatch(/unknown key color/);
    expect([...t.disk.keys()]).toEqual(['a.material.json']);
    const full = setup(
      Object.fromEntries(Array.from({ length: 255 }, (_, i) => [`s${i}.glsl`, TINT])),
    );
    expect((await full.raw('create', { name: 'x', glsl: TINT })).error!.message).toMatch(/256/);
    expect(await full.call('create', { name: 'x' })).toMatchObject({ status: 'stored' });
  });
});

describe('material.apply / check / undo / redo (M2d)', () => {
  const files = {
    'a.material.json': file('a', { shader: 'tint.glsl', values: { tint: [0, 1, 0] } }),
    'b.material.json': file('b', { shader: 'tint.glsl' }),
    'tint.glsl': TINT,
  };
  const user = (t: ReturnType<typeof setup>, id: string) => t.drawn(id).values!.user!.get('tint');

  it('two materials on one GLSL file: an edit of one leaves the other, no pipeline is built', async () => {
    const t = setup(files, [mesh('m', 'a'), mesh('n', 'b')]);
    const r = await t.call('apply', { name: 'a', ops: [set(['values', 'tint'], [0, 0, 1])] });
    expect(r).toEqual({ status: 'applied', revision: 1, errors: [], warnings: [], opCount: 1 });
    expect([user(t, 'a'), user(t, 'b')]).toEqual([
      [0, 0, 1],
      [1, 0, 0],
    ]);
    expect(await t.call('undo', { name: 'a' })).toMatchObject({ status: 'applied' });
    expect(user(t, 'a')).toEqual([0, 1, 0]);
    expect(t.json('a')).toEqual(JSON.parse(files['a.material.json']));
    await t.call('redo', { name: 'a' });
    expect(user(t, 'a')).toEqual([0, 0, 1]);
    expect(t.builds()).toBe(1);
  });

  it('check: values, ops and a GLSL text, with its line; files and output stay', async () => {
    const t = setup(files, [mesh('m', 'a')]);
    await t.call('apply', { name: 'a', ops: [{ op: 'test', path: ['id'], value: 'a' }] });
    const before = [new Map(t.disk), t.drawn('a'), t.builds()];
    const check = (p: Record<string, unknown>) => t.call('check', { name: 'a', ...p });
    expect(await check({ ops: [set(['values', 'roughness'], 0.2)] })).toMatchObject({ ok: true });
    for (const [path, value, want] of [
      [['values', 'nope'], 1, /^values\.nope: .*no such param/],
      [['values', 'tint'], 1, /^values\.tint: expected 3 numbers/],
      [['shader'], 'other.glsl', /other\.glsl does not exist/],
      [['id'], 'c', /id/],
    ] as const)
      expect(await check({ ops: [set([...path], value)] })).toMatchObject({
        ok: false,
        errors: expect.arrayContaining([expect.stringMatching(want)]),
      });
    expect(await check({ glsl: TINT.replace('= tint', '= nope') })).toEqual({
      ok: false,
      errors: [expect.stringMatching(/^materials\/tint\.glsl:5:\d+: .*nope/)],
      warnings: [],
    });
    expect(await check({ glsl: TINT })).toEqual({ ok: true, errors: [], warnings: [] });
    // the text without the param the file sets
    expect(
      await check({ glsl: 'Surface surface(Surface s) { return s; }', ops: [] as unknown[] }).catch(
        String,
      ),
    ).toMatch(/non-empty/);
    expect(await check({ glsl: 'Surface surface(Surface s) { return s; }' })).toMatchObject({
      ok: false,
      errors: [expect.stringMatching(/^values\.tint/)],
    });
    expect((await t.raw('check', { name: 'a' })).error).toMatchObject({ code: 'invalid' });
    expect([new Map(t.disk), t.drawn('a'), t.builds()]).toEqual(before);
  });

  it('a broken shader file: its line in the answer and in get, the meshes keep the last good look', async () => {
    const t = setup(files, [mesh('m', 'a')]);
    await t.call('apply', { name: 'a', ops: [set(['values', 'roughness'], 0.2)] });
    t.outside('tint.glsl', TINT.replace('= tint', '= nope'));
    const r = await t.call('apply', { name: 'a', ops: [set(['values', 'roughness'], 0.3)] });
    expect(r).toMatchObject({ status: 'failed', stage: 'build', opCount: 1 });
    expect(r['errors']).toEqual([expect.stringMatching(/^materials\/tint\.glsl:5:\d+: /)]);
    expect(await t.call('get', { name: 'a' })).toMatchObject({
      status: 'ok',
      state: 'failed',
      problems: r['errors'],
      params: null,
    });
    expect(t.drawn('a')).toMatchObject({ shader: 'tint.glsl', values: { roughness: 0.3 } });
  });

  it('an outside edit during the call is a conflict and stays', async () => {
    const t = setup(files, [mesh('m', 'a')]);
    const theirs = file('a', { values: { roughness: 0.9 } });
    t.race.edit = () => void t.disk.set('a.material.json', theirs);
    const r = await t.raw('apply', { name: 'a', ops: [set(['values', 'metallic'], 1)] });
    expect(r.error).toMatchObject({ code: 'busy', data: { reason: 'conflict' } });
    expect(t.disk.get('a.material.json')).toBe(theirs);
  });

  it('G5R C5: one file that cannot be read does not hide the others', async () => {
    const t = setup({ 'a.material.json': file('a'), 'big.material.json': file('big') });
    t.unreadable.add('big.material.json');
    const bad = {
      status: 'bad',
      problems: ['materials/big.material.json: cannot read: too large'],
    };
    expect(await t.call('list')).toMatchObject({
      materials: [
        { name: 'a', status: 'ok' },
        { name: 'big', ...bad },
      ],
    });
    expect(await t.call('get', { name: 'big' })).toMatchObject(bad);
  });

  it('G5R C6: a create that failed between its two files can be repeated, in a full folder too', async () => {
    const t = setup(
      Object.fromEntries(
        Array.from({ length: MAX_FOLDER_FILES - 2 }, (_, i) => [`f${i}.glsl`, '']),
      ),
    );
    let n = 0;
    t.race.edit = () => {
      if (++n === 2) throw new Error('ENOSPC');
    };
    const args = { name: 'l', glsl: TINT };
    expect((await t.raw('create', args)).error).toBeDefined();
    t.race.edit = null;
    expect(await t.call('create', args)).toMatchObject({ status: 'stored' });
    expect(t.disk.size).toBe(MAX_FOLDER_FILES);
  });

  it('G5R C7: an edit from outside right after the save is not answered as the outcome of the call', async () => {
    const t = setup({ 'a.material.json': file('a') }, [mesh('m', 'a')]);
    await t.call('list');
    t.race.after = () => void setTimeout(() => t.outside('a.material.json', 'not json'), 0);
    const ops = [set(['values'], { roughness: 1 })];
    expect(await t.call('apply', { name: 'a', ops })).toMatchObject({
      status: 'stored',
      errors: [],
      warnings: [expect.stringMatching(/a\.material\.json was changed again after this edit/)],
    });
  });

  it('a file that is not valid is listed and read, not edited', async () => {
    const t = setup({ ...files, 'bad.material.json': '{' }, [mesh('m', 'bad')]);
    expect(await t.call('list')).toMatchObject({
      materials: [{ name: 'a' }, { name: 'b' }, { name: 'bad', status: 'bad' }],
    });
    const got = await t.call('get', { name: 'bad' });
    expect(got).toMatchObject({ status: 'bad', params: null, meshes: [{ id: 'm' }] });
    expect(got['problems']).toEqual([expect.stringMatching(/not JSON/)]);
    const r = await t.raw('apply', { name: 'bad', ops: [set(['values'], {})] });
    expect(r.error).toMatchObject({ code: 'invalid' });
  });
});

describe('F4R: values and declarations out of range', () => {
  const ODD = `/* rr-material
{"params": {
  "w": {"type": "float", "default": 5, "doc": "", "min": 0, "max": 1},
  "x": {"type": "float", "default": 5, "doc": "", "min": 2, "max": 1}
}}
*/
Surface surface(Surface s, float w, float x) { return s; }
`;
  const PROBLEMS = [
    'param w: declared default: out of range [0, 1] (the nearest value is used)',
    'param x: min 2 is above max 1 (the range is not used)',
  ];

  it.each([['drawn', [mesh('m', 'a')]] as const, ['unused', []] as const])(
    'a declaration that contradicts itself is a warning (%s)',
    async (_name, entities) => {
      const t = setup({ 'a.material.json': file('a', { shader: 'a.glsl' }), 'a.glsl': ODD }, [
        ...entities,
      ]);
      for (let i = 0; i < 10; i++) {
        t.project();
        await new Promise((r) => setTimeout(r, 0));
      }
      const got = await t.call('get', { name: 'a' });
      expect(got).toMatchObject({ status: 'ok', values: { w: 1, x: 5 } });
      expect(got.params).toMatchObject([
        { name: 'w', default: 1, min: 0, max: 1 },
        { name: 'x', default: 5 },
      ]);
      expect((got['params'] as unknown[])[1]).not.toHaveProperty('min');
      for (const p of PROBLEMS) expect(String(got['problems'])).toContain(p);
      const ops = [set(['values'], { x: 7 })];
      expect(await t.call('check', { name: 'a', ops })).toMatchObject({
        ok: true,
        warnings: PROBLEMS,
      });
    },
  );

  it('a colour outside 0..1 is refused; a file that has one loads without it', async () => {
    const t = setup(
      { 'a.material.json': file('a', { values: { color: [2, -1, 0], roughness: 0.2 } }) },
      [mesh('m', 'a')],
    );
    const reason = 'values.color: out of range [0, 1] (each channel)';
    for (let i = 0; i < 10; i++) {
      t.project();
      await new Promise((r) => setTimeout(r, 0));
    }
    const got = await t.call('get', { name: 'a' });
    expect(got).toMatchObject({
      status: 'ok',
      state: 'ready',
      values: { color: [0.8, 0.8, 0.8], roughness: 0.2 },
    });
    expect(String(got['problems'])).toContain(reason);
    const check = (color: number[]) =>
      t.call('check', { name: 'a', ops: [set(['values', 'color'], color)] });
    expect(await check([1, 0, 0.5])).toMatchObject({ ok: true });
    const fresh = await t.raw('create', { name: 'b', values: { color: [0, 0, 1.5] } });
    expect(fresh.error!.message).toContain(reason);
  });
});

it('F4R: material.create names everything the New Shader text says surface() can read', () => {
  const text = MATERIAL_API_METHODS.find((m) => m.name === 'material.create')!.summary;
  const comment = DEFAULT_SURFACE_GLSL.slice(0, DEFAULT_SURFACE_GLSL.indexOf('\nSurface surface'));
  const also = /Also visible: ([\s\S]*?) Params of its own/.exec(comment)![1]!;
  const names = also.match(/\b(?:v[A-Z]\w*|\w*[tT]ime|resolution|rr[A-Z]\w*)/g)!;
  expect(names).toHaveLength(11);
  for (const name of names) expect(text).toMatch(new RegExp(`\\b${name}\\b`));
});
