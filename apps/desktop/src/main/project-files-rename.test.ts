import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  defaultScene,
  parseSceneFile,
  postProcessData,
  serializeSceneFile,
  type Entity,
  type Scene,
} from '@render-riff/scene';
import { serializeProjectFile, parseProjectFile } from '../shared/project';
import { renameItem, type FileOpsHost } from './project-files';
import { readProjectFunctionFiles } from './project-function-files';
import {
  roleDataOf,
  roleSpec,
  rot,
  testEntity,
  withRole,
} from '@render-riff/scene/src/test-builders';
import { createWriteGate } from './write-gate';

/** PB06 (Q124 rewrite): Rename rewrites the references in the saved scenes (temp project). */
let tmp: string;
let root: string;
let open: string[];
let host: FileOpsHost;
const base: Entity = testEntity({
  id: 'x',
  name: 'x',
  parent: null,
  transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
  role: 'sdf',
  data: {},
  components: [],
});
const sdf = (id: string, name: string, map: string): Entity =>
  withRole(
    { ...base, id, name },
    roleSpec('sdf', undefined, { map, size: [1, 1, 1], color: [1, 1, 1] }),
  );
const post = (id: string, name: string, lut: string): Entity =>
  withRole(
    { ...base, id, name },
    roleSpec('postProcess', undefined, postProcessData({ 'grade.lut.path': lut })),
  );
const writeScene = (name: string, ...entities: Entity[]) => {
  const scene: Scene = { ...defaultScene(), entities };
  writeFileSync(join(root, 'scenes', `${name}.scene.json`), serializeSceneFile(scene));
};
const readScene = (name: string): Scene => {
  const r = parseSceneFile(readFileSync(join(root, 'scenes', `${name}.scene.json`), 'utf8'));
  if (!r.ok) throw new Error(r.problem);
  return r.scene;
};
const mapOf = (name: string, i = 0) =>
  (roleDataOf(readScene(name).entities[i]!) as { map: string }).map;
const tmpFiles = () => readdirSync(join(root, 'scenes')).filter((f) => f.endsWith('.tmp'));

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'rr-pb06-'));
  root = join(tmp, 'proj');
  mkdirSync(join(root, 'scenes'), { recursive: true });
  mkdirSync(join(root, 'sdf'));
  mkdirSync(join(root, 'luts'));
  writeFileSync(join(root, 'project.json'), '{}');
  writeFileSync(join(root, 'sdf', 'sphere.glsl'), '// user code');
  writeFileSync(join(root, 'luts', 'warm.cube'), 'x');
  open = [];
  host = {
    root,
    recordingsDir: join(tmp, 'recordings'),
    shaderTemplate: '',
    trash: async () => undefined,
    reveal: () => undefined,
    copy: () => undefined,
    sceneGuard: (fn) => fn(open),
    gate: createWriteGate(),
  };
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe('Rename rewrites the saved scenes', () => {
  it('every saved scene that uses an SDF map follows it; the others are untouched', async () => {
    writeScene('main', sdf('a', 'Ball', 'sphere.glsl'));
    writeScene('b', sdf('b1', 'Blob', 'blob.glsl'), sdf('b2', 'Ball 2', 'sphere.glsl'));
    open = ['main']; // the editor's: left to the editor
    const before = readFileSync(join(root, 'scenes', 'main.scene.json'), 'utf8');
    const r = await renameItem(host, 'sdf/sphere.glsl', 'ball.glsl');
    expect(r).toMatchObject({
      ok: true,
      path: 'sdf/ball.glsl',
      refs: {
        updated: [{ scene: 'b', count: 1 }],
        openReferrers: ['main'],
        failed: [],
        notChecked: null,
      },
    });
    expect(mapOf('b', 0)).toBe('blob.glsl');
    expect(mapOf('b', 1)).toBe('ball.glsl');
    expect(readFileSync(join(root, 'scenes', 'main.scene.json'), 'utf8')).toBe(before);
    expect(existsSync(join(root, 'sdf', 'ball.glsl'))).toBe(true);
    expect(tmpFiles()).toEqual([]);
  });

  it('a folder rename rewrites a LUT under it; a scene without references is not rewritten', async () => {
    writeScene('b', post('p', 'Grade', 'luts/warm.cube'));
    writeScene('c', sdf('c1', 'Ball', 'sphere.glsl'));
    const cBefore = readFileSync(join(root, 'scenes', 'c.scene.json'), 'utf8');
    const r = await renameItem(host, 'luts', 'colors');
    expect(r).toMatchObject({ ok: true, refs: { updated: [{ scene: 'b', count: 1 }] } });
    expect(JSON.stringify(roleDataOf(readScene('b').entities[0]!))).toContain('colors/warm.cube');
    expect(readFileSync(join(root, 'scenes', 'c.scene.json'), 'utf8')).toBe(cBefore);
  });

  it('a rename nothing refers to changes no scene', async () => {
    writeScene('b', sdf('b1', 'Blob', 'blob.glsl'));
    const r = await renameItem(host, 'sdf/sphere.glsl', 'ball.glsl');
    expect(r).toMatchObject({ ok: true, refs: { updated: [], failed: [] } });
  });

  it('a name the reference could not load refuses the whole Rename: nothing moved, nothing written', async () => {
    writeScene('b', sdf('b1', 'Ball', 'sphere.glsl'));
    const before = readFileSync(join(root, 'scenes', 'b.scene.json'), 'utf8');
    const r = await renameItem(host, 'sdf/sphere.glsl', 'a ball.glsl');
    expect(r).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/scene "b".*SDF object "Ball"/),
    });
    expect(existsSync(join(root, 'sdf', 'sphere.glsl'))).toBe(true);
    expect(readFileSync(join(root, 'scenes', 'b.scene.json'), 'utf8')).toBe(before);
    expect(tmpFiles()).toEqual([]);
  });

  it('a Rename that fails on disk (target exists) leaves every scene as it was', async () => {
    writeScene('b', sdf('b1', 'Ball', 'sphere.glsl'));
    writeFileSync(join(root, 'sdf', 'ball.glsl'), 'other');
    const r = await renameItem(host, 'sdf/sphere.glsl', 'ball.glsl');
    expect(r).toMatchObject({ ok: false });
    expect(mapOf('b')).toBe('sphere.glsl');
    expect(tmpFiles()).toEqual([]);
  });

  it('a scene that cannot be read is said (notChecked); the others are still rewritten', async () => {
    writeScene('b', sdf('b1', 'Ball', 'sphere.glsl'));
    writeFileSync(join(root, 'scenes', 'broken.scene.json'), '{ not json');
    const r = await renameItem(host, 'sdf/sphere.glsl', 'ball.glsl');
    expect(r).toMatchObject({ ok: true, refs: { updated: [{ scene: 'b', count: 1 }] } });
    expect(r.ok && r.refs.notChecked).toMatch(/scenes\/broken\.scene\.json/); // the file is named (R702 S8)
    expect(String(r.ok && r.refs.notChecked).match(/broken\.scene\.json/g)).toHaveLength(1); // once
    expect(mapOf('b')).toBe('ball.glsl');
  });

  it('an older-format scene that uses the item refuses the Rename (it would be migrated blind)', async () => {
    writeScene('old', sdf('a', 'Ball', 'sphere.glsl'));
    const path = join(root, 'scenes', 'old.scene.json');
    const v = JSON.parse(readFileSync(path, 'utf8'));
    v.scene.version = 3;
    writeFileSync(path, JSON.stringify(v));
    const r = await renameItem(host, 'sdf/sphere.glsl', 'ball.glsl');
    expect(r).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/"old".*older file format/),
    });
    expect(existsSync(join(root, 'sdf', 'sphere.glsl'))).toBe(true);
    expect(tmpFiles()).toEqual([]);
  });

  it('partial failure: the Rename stands, the scene that failed is named, its file unchanged', async () => {
    writeScene('b', sdf('b1', 'Ball', 'sphere.glsl'));
    writeScene('c', sdf('c1', 'Ball', 'sphere.glsl'));
    const cBefore = readFileSync(join(root, 'scenes', 'c.scene.json'), 'utf8');
    const failing: FileOpsHost = {
      ...host,
      commitFile: (tmpFile, dest) =>
        dest.endsWith('c.scene.json')
          ? Promise.reject(new Error('EACCES: denied'))
          : rename(tmpFile, dest),
    };
    const r = await renameItem(failing, 'sdf/sphere.glsl', 'ball.glsl');
    expect(r).toMatchObject({
      ok: true,
      path: 'sdf/ball.glsl',
      refs: {
        updated: [{ scene: 'b', count: 1 }],
        failed: [{ scene: 'c', reason: 'EACCES: denied' }],
      },
    });
    expect(existsSync(join(root, 'sdf', 'ball.glsl'))).toBe(true);
    expect(mapOf('b')).toBe('ball.glsl');
    expect(readFileSync(join(root, 'scenes', 'c.scene.json'), 'utf8')).toBe(cBefore);
    expect(tmpFiles()).toEqual([]);
  });

  it('renaming the folder that holds the scene itself still switches the staged file over', async () => {
    writeFileSync(join(root, 'scenes', 'cool.cube'), 'x');
    writeScene('b', post('p', 'Grade', 'scenes/cool.cube'));
    const r = await renameItem(host, 'scenes', 'stages');
    expect(r).toMatchObject({
      ok: true,
      refs: { updated: [{ scene: 'b', count: 1 }], failed: [] },
    });
    const text = readFileSync(join(root, 'stages', 'b.scene.json'), 'utf8');
    expect(text).toContain('stages/cool.cube');
    expect(readdirSync(join(root, 'stages')).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });
});

describe("Rename keeps the fixed functions' files in project.json (PB07, Q130)", () => {
  const writeProject = (settings: Record<string, unknown> = {}) =>
    writeFileSync(join(root, 'project.json'), serializeProjectFile({ name: 'P', settings }));
  const functions = {
    'field.fieldUpdate': 'field/fieldUpdate.glsl',
    'post.grade': 'post/grade.glsl',
  };
  beforeEach(() => {
    mkdirSync(join(root, 'field'));
    writeFileSync(join(root, 'field', 'fieldUpdate.glsl'), '// user field code');
  });

  it('a renamed field file is written to the map; a restart (a fresh read) sees it; nothing re-created', async () => {
    writeProject({ web: { keep: true } });
    const r = await renameItem(host, 'field/fieldUpdate.glsl', 'mine.glsl', functions);
    expect(r).toMatchObject({
      ok: true,
      refs: { functionFiles: { moved: ['field.fieldUpdate'], problem: null } },
    });
    expect(await readProjectFunctionFiles(root)).toEqual({
      'field.fieldUpdate': 'field/mine.glsl',
    });
    const file = parseProjectFile(readFileSync(join(root, 'project.json'), 'utf8'));
    expect(file.ok && file.project).toMatchObject({ name: 'P', settings: { web: { keep: true } } });
    expect(readFileSync(join(root, 'field', 'mine.glsl'), 'utf8')).toBe('// user field code');
    expect(existsSync(join(root, 'field', 'fieldUpdate.glsl'))).toBe(false);
    // renaming it again moves the entry on (the editor now reports the mapped path)
    const again = await renameItem(host, 'field/mine.glsl', 'second.glsl', {
      ...functions,
      'field.fieldUpdate': 'field/mine.glsl',
    });
    expect(again).toMatchObject({ ok: true });
    expect(await readProjectFunctionFiles(root)).toEqual({
      'field.fieldUpdate': 'field/second.glsl',
    });
  });

  it('a folder rename moves every function inside it; others keep their entry', async () => {
    writeProject({ functionFiles: { 'post.grade': 'post/grade.glsl' } });
    const r = await renameItem(host, 'field', 'lane', functions);
    expect(r).toMatchObject({
      ok: true,
      refs: { functionFiles: { moved: ['field.fieldUpdate'] } },
    });
    expect(await readProjectFunctionFiles(root)).toEqual({
      'post.grade': 'post/grade.glsl',
      'field.fieldUpdate': 'lane/fieldUpdate.glsl',
    });
  });

  it('project.json is untouched when no function file moved (also when it is unusable)', async () => {
    // the beforeEach project.json is '{}': not a project file
    const r = await renameItem(host, 'sdf/sphere.glsl', 'ball.glsl', functions);
    expect(r).toMatchObject({ ok: true, refs: { functionFiles: { moved: [], problem: null } } });
    expect(readFileSync(join(root, 'project.json'), 'utf8')).toBe('{}');
  });

  it('an unusable project.json: the rename stands and says the map was not written', async () => {
    const r = await renameItem(host, 'field/fieldUpdate.glsl', 'mine.glsl', functions);
    expect(r).toMatchObject({ ok: true, path: 'field/mine.glsl' });
    expect(r.ok && r.refs.functionFiles.problem).toMatch(/project\.json is unusable/);
    expect(readFileSync(join(root, 'project.json'), 'utf8')).toBe('{}');
    expect(await readProjectFunctionFiles(root)).toEqual({});
  });

  it('the map argument is data only: a bad one writes nothing', async () => {
    writeProject();
    const r = await renameItem(host, 'field/fieldUpdate.glsl', 'mine.glsl', 'nope');
    expect(r).toMatchObject({ ok: true, refs: { functionFiles: { moved: [] } } });
    expect(await readProjectFunctionFiles(root)).toEqual({});
  });
});

describe('G2a-2: renaming a custom module file rewrites the effect files naming it', () => {
  const effect = (module: string) => ({
    version: 1,
    id: 'pc',
    update: [
      { id: 'm', module },
      { id: 'd', module: 'Drag' },
    ],
  });
  beforeEach(() => {
    mkdirSync(join(root, 'vfx'), { recursive: true });
    writeFileSync(join(root, 'vfx', 'lift.glsl'), '// module');
    writeFileSync(join(root, 'vfx', 'pc.vfx.json'), JSON.stringify(effect('lift.glsl')));
    writeFileSync(join(root, 'vfx', 'other.vfx.json'), JSON.stringify(effect('else.glsl')));
  });

  it('the effect names the new file; the other effect is untouched; no temp file is left', async () => {
    const before = readFileSync(join(root, 'vfx', 'other.vfx.json'), 'utf8');
    const r = await renameItem(host, 'vfx/lift.glsl', 'up.glsl', {});
    expect(r).toMatchObject({
      ok: true,
      refs: { updated: [{ scene: 'vfx/pc.vfx.json', count: 1 }] },
    });
    expect(JSON.parse(readFileSync(join(root, 'vfx', 'pc.vfx.json'), 'utf8'))).toEqual(
      effect('up.glsl'),
    );
    expect(readFileSync(join(root, 'vfx', 'other.vfx.json'), 'utf8')).toBe(before);
    expect(readdirSync(join(root, 'vfx')).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('renaming the vfx folder is refused while an effect names a module (nothing renamed)', async () => {
    const r = await renameItem(host, 'vfx', 'fx', {});
    expect(r).toMatchObject({ ok: false });
    expect(existsSync(join(root, 'vfx', 'lift.glsl'))).toBe(true);
  });
});

describe('Rename in post/ (G5P4)', () => {
  const file = (name: string) => join(root, 'post', name);
  const json = (name: string) => JSON.parse(readFileSync(file(name), 'utf8')) as unknown;
  const pass = (id: string, shader = 'lines.glsl') => ({ version: 1, id, shader, point: 'final' });
  const write = (name: string, v: unknown) =>
    writeFileSync(file(name), typeof v === 'string' ? v : JSON.stringify(v));
  const slots = (targets: Record<string, string | null>) =>
    writeFileSync(
      join(root, 'project.json'),
      serializeProjectFile({ name: 'P', settings: { midi: { targets } } }),
    );
  const temps = () => readdirSync(join(root, 'post')).filter((f) => f.endsWith('.tmp'));
  beforeEach(() => {
    mkdirSync(join(root, 'post'));
    write('lines.glsl', '// glsl');
    write('a.post.json', pass('a'));
    write('ab.post.json', pass('ab'));
    write('other.post.json', pass('other', 'other.glsl'));
  });

  it('a shader two post files use: both follow, the third is not written', async () => {
    const before = readFileSync(file('other.post.json'), 'utf8');
    const r = await renameItem(host, 'post/lines.glsl', 'scan.glsl');
    expect(r).toMatchObject({
      ok: true,
      refs: {
        updated: [
          { scene: 'post/a.post.json', count: 1 },
          { scene: 'post/ab.post.json', count: 1 },
        ],
        failed: [],
        notChecked: null,
      },
    });
    expect(json('a.post.json')).toEqual(pass('a', 'scan.glsl'));
    expect(json('ab.post.json')).toEqual(pass('ab', 'scan.glsl'));
    expect(readFileSync(file('other.post.json'), 'utf8')).toBe(before);
    expect(temps()).toEqual([]);
  });

  it('a post file: its id and the MIDI slots on its params follow, the windows are told', async () => {
    slots({ 1: 'post.a.mix', 2: 'post.ab.mix', 3: null });
    const told: unknown[] = [];
    const h: FileOpsHost = { ...host, midiTargetsChanged: (t) => void told.push(t.overrides) };
    const r = await renameItem(h, 'post/a.post.json', 'b.post.json');
    expect(r).toMatchObject({
      ok: true,
      refs: {
        updated: [{ scene: 'post/b.post.json', count: 1 }],
        midi: { slots: [1], problem: null },
      },
    });
    expect(json('b.post.json')).toEqual(pass('b'));
    expect(existsSync(file('a.post.json'))).toBe(false);
    const want = { 1: 'post.b.mix', 2: 'post.ab.mix', 3: null };
    expect(told).toEqual([want]);
    const p = parseProjectFile(readFileSync(join(root, 'project.json'), 'utf8'));
    expect(p.ok && p.project.settings).toEqual({ midi: { targets: want } });
    expect(temps()).toEqual([]);
  });

  it('M3a: a material file: the MIDI slots on its live params follow', async () => {
    slots({ 1: 'material.a.roughness', 2: 'material.ab.roughness', 4: 'post.a.mix' });
    mkdirSync(join(root, 'materials'), { recursive: true });
    writeFileSync(
      join(root, 'materials/a.material.json'),
      JSON.stringify({ version: 1, id: 'a', values: {} }),
    );
    const r = await renameItem(host, 'materials/a.material.json', 'b.material.json');
    expect(r).toMatchObject({ ok: true, refs: { midi: { slots: [1], problem: null } } });
    const p = parseProjectFile(readFileSync(join(root, 'project.json'), 'utf8'));
    expect(p.ok && p.project.settings).toEqual({
      midi: {
        targets: { 1: 'material.b.roughness', 2: 'material.ab.roughness', 4: 'post.a.mix' },
      },
    });
  });

  describe('M4R: remote.json', () => {
    const at = () => join(root, 'remote.json');
    const layout = (material: string, post: string) => ({
      kind: 'render-riff.remote',
      version: 1,
      note: 'mine',
      pages: [
        {
          name: 'P',
          controls: [
            { type: 'fader', param: `${material}.roughness`, label: 'R' },
            { type: 'xy', x: 'material.ab.metallic', y: `${material}.metallic` },
            { type: 'toggle', param: `${post}.enabled` },
          ],
        },
      ],
      presets: [{ name: 'S', values: { [`${material}.roughness`]: 0.5, 'bloom.intensity': 1 } }],
    });
    const material = () => {
      mkdirSync(join(root, 'materials'), { recursive: true });
      writeFileSync(
        join(root, 'materials/a.material.json'),
        JSON.stringify({ version: 1, id: 'a' }),
      );
      return renameItem(host, 'materials/a.material.json', 'b.material.json');
    };
    const remotes = () => readdirSync(root).filter((f) => f.startsWith('remote.json'));

    it('controls and presets follow a renamed material, then a post pass; the rest stays', async () => {
      writeFileSync(at(), JSON.stringify(layout('material.a', 'post.a')));
      expect(await material()).toMatchObject({
        ok: true,
        refs: { remote: { ids: ['material.a.roughness', 'material.a.metallic'], problem: null } },
      });
      expect(JSON.parse(readFileSync(at(), 'utf8'))).toEqual(layout('material.b', 'post.a'));
      const r = await renameItem(host, 'post/a.post.json', 'b.post.json');
      expect(r).toMatchObject({ ok: true, refs: { remote: { ids: ['post.a.enabled'] } } });
      expect(JSON.parse(readFileSync(at(), 'utf8'))).toEqual(layout('material.b', 'post.b'));
      expect(remotes()).toEqual(['remote.json']);
    });

    it('no remote.json, or one that names none of them: nothing is written', async () => {
      expect(await material()).toMatchObject({ refs: { remote: { ids: [], problem: null } } });
      expect(remotes()).toEqual([]);
      const text = JSON.stringify(layout('material.x', 'post.x'));
      writeFileSync(at(), text);
      const r = await renameItem(host, 'post/a.post.json', 'b.post.json');
      expect(r).toMatchObject({ ok: true, refs: { remote: { ids: [], problem: null } } });
      expect(readFileSync(at(), 'utf8')).toBe(text);
    });

    it.each(['{"pages": [material.a', '{"kind": "other", "x": "material.a.roughness"}', 'null'])(
      'a file that is no layout does not stop the rename, is left as it is, and is told: %s',
      async (text) => {
        writeFileSync(at(), text);
        const r = await material();
        expect(r).toMatchObject({ ok: true, path: 'materials/b.material.json' });
        expect(r.ok && r.refs.remote?.problem).toBeTruthy();
        expect(readFileSync(at(), 'utf8')).toBe(text);
        expect(remotes()).toEqual(['remote.json']);
      },
    );

    it('a remote.json that cannot be read (a folder)', async () => {
      mkdirSync(at());
      const r = await material();
      expect(r.ok && r.refs.remote?.problem).toBeTruthy();
    });
  });

  it('refused up front: a taken or unusable name, a broken post file, the folder', async () => {
    write('bad.post.json', '{');
    for (const [from, to] of [
      ['post/a.post.json', 'ab.post.json'],
      ['post/a.post.json', 'a b.post.json'],
      ['post/a.post.json', 'a.json'],
      ['post/bad.post.json', 'good.post.json'],
      ['post/lines.glsl', 'grade.glsl'],
      ['post', 'passes'],
    ] as const)
      expect(await renameItem(host, from, to), `${from} -> ${to}`).toMatchObject({ ok: false });
    expect(json('a.post.json')).toEqual(pass('a'));
    expect(existsSync(file('lines.glsl'))).toBe(true);
    expect(temps()).toEqual([]);
  });

  it('a post file edited while the rename runs keeps the edit and is named', async () => {
    const h: FileOpsHost = {
      ...host,
      commitFile: async (from, to) => {
        write('ab.post.json', '{"edited": true}'); // while `a` is written
        await rename(from, to);
      },
    };
    const r = await renameItem(h, 'post/lines.glsl', 'scan.glsl');
    expect(r).toMatchObject({
      ok: true,
      refs: { failed: [{ scene: 'post/ab.post.json', reason: expect.stringMatching(/changed/) }] },
    });
    expect(json('ab.post.json')).toEqual({ edited: true });
  });
});

describe('Rename in materials/ (M2d)', () => {
  const file = (name: string) => join(root, 'materials', name);
  const json = (name: string) => JSON.parse(readFileSync(file(name), 'utf8')) as unknown;
  const doc = (id: string, shader = 'tint.glsl') => ({ version: 1, id, shader });
  const write = (name: string, v: unknown) =>
    writeFileSync(file(name), typeof v === 'string' ? v : JSON.stringify(v));
  const mesh = (id: string, material?: string) =>
    testEntity({ id, name: id, role: 'mesh', sub: 'cube', data: material ? { material } : {} });
  const materials = (scene: string) =>
    readScene(scene).entities.map((e) => (roleDataOf(e) as { material?: string }).material);
  beforeEach(() => {
    mkdirSync(join(root, 'materials'));
    write('tint.glsl', '// glsl');
    write('a.material.json', doc('a'));
    write('b.material.json', doc('b'));
    writeScene('one', mesh('m1', 'a'), mesh('m2', 'b'), mesh('m3'));
    writeScene('two', mesh('m1', 'a'), mesh('m2', 'a'));
    writeScene('three', mesh('m1', 'b'));
  });

  it('a material file: its id and every scene follow; the open scene is left to the editor', async () => {
    open.push('one');
    const r = await renameItem(host, 'materials/a.material.json', 'gold.material.json');
    expect(r).toMatchObject({
      ok: true,
      refs: {
        updated: [
          { scene: 'two', count: 2 },
          { scene: 'materials/gold.material.json', count: 1 },
        ],
        openReferrers: ['one'],
        failed: [],
        notChecked: null,
      },
    });
    expect(json('gold.material.json')).toEqual(doc('gold'));
    expect(existsSync(file('a.material.json'))).toBe(false);
    expect(materials('two')).toEqual(['gold', 'gold']);
    expect(materials('one')).toEqual(['a', 'b', undefined]);
    expect(materials('three')).toEqual(['b']);
  });

  it('a GLSL file two materials use: both follow; a file that is not JSON is named', async () => {
    write('bad.material.json', '{');
    const r = await renameItem(host, 'materials/tint.glsl', 'wash.glsl');
    expect(r).toMatchObject({
      ok: true,
      refs: {
        updated: [
          { scene: 'materials/a.material.json', count: 1 },
          { scene: 'materials/b.material.json', count: 1 },
        ],
        notChecked: expect.stringMatching(/materials\/bad\.material\.json/),
      },
    });
    expect([json('a.material.json'), json('b.material.json')]).toEqual([
      doc('a', 'wash.glsl'),
      doc('b', 'wash.glsl'),
    ]);
    // the unreadable file itself cannot get another id
    expect(await renameItem(host, 'materials/bad.material.json', 'c.material.json')).toMatchObject({
      ok: false,
    });
  });

  it('refused up front, with nothing renamed: a name that does not load, a taken one, the folder', async () => {
    for (const [from, to] of [
      ['materials/a.material.json', 'a b.material.json'],
      ['materials/a.material.json', 'a.json'],
      ['materials/a.material.json', 'b.material.json'],
      ['materials/tint.glsl', 'tint.txt'],
      ['materials', 'looks'],
    ] as const)
      expect(await renameItem(host, from, to), `${from} -> ${to}`).toMatchObject({ ok: false });
    expect(materials('two')).toEqual(['a', 'a']);
    expect(readdirSync(join(root, 'materials')).sort()).toEqual([
      'a.material.json',
      'b.material.json',
      'tint.glsl',
    ]);
  });
});

describe('Rename in textures/ (M4U)', () => {
  const material = (id: string) => join(root, 'materials', `${id}.material.json`);
  const texturesIn = (id: string) =>
    (JSON.parse(readFileSync(material(id), 'utf8')) as { textures: unknown }).textures;
  beforeEach(() => {
    for (const dir of ['materials', 'textures']) mkdirSync(join(root, dir));
    writeFileSync(join(root, 'textures', 'wood.png'), 'png');
    for (const [id, textures] of [
      ['a', { color: 'wood.png', mask: 'wood.png' }],
      ['b', { color: 'other.png' }],
    ] as const)
      writeFileSync(material(id), JSON.stringify({ version: 1, id, textures }));
  });

  it('every material that names the image follows; the others are not written', async () => {
    const before = readFileSync(material('b'), 'utf8');
    const r = await renameItem(host, 'textures/wood.png', 'oak.png');
    expect(r).toMatchObject({
      ok: true,
      refs: { updated: [{ scene: 'materials/a.material.json', count: 2 }], failed: [] },
    });
    expect(texturesIn('a')).toEqual({ color: 'oak.png', mask: 'oak.png' });
    expect(readFileSync(material('b'), 'utf8')).toBe(before);
    expect(readdirSync(join(root, 'textures'))).toEqual(['oak.png']);
  });

  it('refused with nothing renamed: a name a material could not load, the folder', async () => {
    for (const [from, to] of [
      ['textures/wood.png', 'my wood.png'],
      ['textures/wood.png', 'wood.gif'],
      ['textures', 'images'],
    ] as const) {
      const r = await renameItem(host, from, to);
      expect(r.ok ? '' : r.reason).toContain('materials/a.material.json');
    }
    expect(texturesIn('a')).toEqual({ color: 'wood.png', mask: 'wood.png' });
    expect(readdirSync(join(root, 'textures'))).toEqual(['wood.png']);
    expect(readdirSync(join(root, 'materials')).sort()).toEqual([
      'a.material.json',
      'b.material.json',
    ]);
  });
});
