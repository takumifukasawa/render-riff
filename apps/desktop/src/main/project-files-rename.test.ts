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
import { renameItem, type FileOpsHost } from './project-files';

/** PB06 (Q124 rewrite): Rename rewrites the references in the saved scenes (temp project). */
let tmp: string;
let root: string;
let open: string[];
let host: FileOpsHost;
const base: Entity = {
  id: 'x',
  name: 'x',
  parent: null,
  transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
  actor: { type: 'sdf', data: {} },
  components: {},
};
const sdf = (id: string, name: string, map: string): Entity => ({
  ...base,
  id,
  name,
  actor: { type: 'sdf', data: { map, size: [1, 1, 1], color: [1, 1, 1] } },
});
const post = (id: string, name: string, lut: string): Entity => ({
  ...base,
  id,
  name,
  actor: { type: 'postProcess', data: postProcessData({ 'grade.lut.path': lut }) },
});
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
  (readScene(name).entities[i]!.actor.data as { map: string }).map;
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
    expect(JSON.stringify(readScene('b').entities[0]!.actor.data)).toContain('colors/warm.cube');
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
    expect(r.ok && r.refs.notChecked).toMatch(/broken/);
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
