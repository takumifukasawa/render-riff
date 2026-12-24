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
import { defaultScene, parseSceneFile, serializeSceneFile, type Scene } from '@render-riff/scene';
import {
  roleDataOf,
  roleSpec,
  rot,
  testEntity,
  withRole,
} from '@render-riff/scene/src/test-builders';
import { newProject, serializeProjectFile } from '../shared/project';
import { renameItem, trashItems, type FileOpsHost } from './project-files';
import { createSceneSaves, loadScene, saveScene, type SceneSaves } from './scene-save';
import {
  createSketchFiles,
  disposeSketchFiles,
  loadSketchFiles,
  replaceSketchFiles,
  saveSketchFiles,
  watchSketchFiles,
  type SketchFiles,
} from './sketch-files';
import { createWriteGate, runWrite, type WriteGate } from './write-gate';

/** RQ1: the app's own saves that are asked while a Rename / Delete of the Project panel runs. */
let tmp: string;
let root: string;
let gate: WriteGate;
let files: SketchFiles;
let scenes: SceneSaves;
let host: FileOpsHost;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const at = (path: string) => join(root, ...path.split('/'));
const read = (path: string) => readFileSync(at(path), 'utf8');
const json = (path: string) => JSON.parse(read(path)) as Record<string, unknown>;
const put = (path: string, text: string) => writeFileSync(at(path), text);
const doc = (id: string, more: object = {}) =>
  `${JSON.stringify({ version: 1, id, shader: 'glow.glsl', ...more }, null, 2)}\n`;
const scene = (...maps: string[]): Scene => ({
  ...defaultScene(),
  entities: maps.map((map, i) =>
    withRole(
      testEntity({
        id: `e${i}`,
        name: `e${i}`,
        parent: null,
        transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
        role: 'sdf',
        data: {},
        components: [],
      }),
      roleSpec('sdf', undefined, { map, size: [1, 1, 1], color: [1, 1, 1] }),
    ),
  ),
});
const mapsOf = (path: string) => {
  const r = parseSceneFile(read(path));
  if (!r.ok) throw new Error(r.problem);
  return r.scene.entities.map((e) => (roleDataOf(e) as { map: string }).map);
};

/** Until the operation just started holds the saves (microtasks only: it has read nothing yet). */
async function held() {
  for (let i = 0; i < 20 && !gate.hold; i++) await Promise.resolve();
  expect(gate.hold).not.toBeNull();
}

/** Rename with `save` asked between the rename's read and its write of a file that refers to it. */
async function renameWhile(path: string, name: string, save: () => Promise<unknown>) {
  let saved: Promise<unknown> | undefined;
  const r = await renameItem(
    {
      ...host,
      commitFile: async (from, to) => {
        if (!saved) {
          saved = save();
          saved.catch(() => undefined);
          await sleep(60); // a save nothing holds back lands here
        }
        await rename(from, to);
      },
    },
    path,
    name,
  );
  if (!saved) throw new Error('the rename rewrote no file');
  return { r, saved };
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'rr-rq1-'));
  root = join(tmp, 'proj');
  for (const d of ['scenes', 'sdf', 'post', 'vfx']) mkdirSync(join(root, d), { recursive: true });
  put('project.json', '{}');
  put('sdf/sphere.glsl', '// v1');
  put('post/glow.glsl', '// v1');
  put('post/a.post.json', doc('a'));
  put('scenes/b.scene.json', serializeSceneFile(scene('sphere.glsl')));
  gate = createWriteGate();
  files = createSketchFiles(root, 20, gate);
  scenes = createSceneSaves(() => root, gate);
  host = {
    root,
    recordingsDir: join(tmp, 'recordings'),
    shaderTemplate: '',
    trash: async (abs) => rmSync(abs, { recursive: true }),
    reveal: () => undefined,
    copy: () => undefined,
    sceneGuard: (fn) => fn([]),
    gate,
  };
});
afterEach(() => {
  disposeSketchFiles(files);
  rmSync(tmp, { recursive: true, force: true });
});

describe('a save asked during a Rename', () => {
  it('of the renamed document: goes to the new name with the new id', async () => {
    const { r, saved } = await renameWhile('post/a.post.json', 'b.post.json', () =>
      saveSketchFiles(files, 'post', doc('a', { mix: 0.5 }), 'a.post.json'),
    );
    await saved;
    expect(r).toMatchObject({ ok: true, refs: { failed: [] } });
    expect(existsSync(at('post/a.post.json'))).toBe(false);
    expect(json('post/b.post.json')).toMatchObject({ id: 'b', mix: 0.5 });
  });

  it('of a renamed shader: goes to the new name', async () => {
    const { saved } = await renameWhile('post/glow.glsl', 'shine.glsl', () =>
      saveSketchFiles(files, 'post', '// v2', 'glow.glsl'),
    );
    await saved;
    expect(existsSync(at('post/glow.glsl'))).toBe(false);
    expect(read('post/shine.glsl')).toBe('// v2');
    expect(json('post/a.post.json')).toMatchObject({ shader: 'shine.glsl' });
  });

  it('of a document the rename rewrites: keeps the edit and the new reference', async () => {
    const { r, saved } = await renameWhile('post/glow.glsl', 'shine.glsl', () =>
      saveSketchFiles(files, 'post', doc('a', { mix: 0.5 }), 'a.post.json'),
    );
    await saved;
    expect(r).toMatchObject({ ok: true, refs: { failed: [] } });
    expect(json('post/a.post.json')).toMatchObject({ shader: 'shine.glsl', mix: 0.5 });
  });

  it('of a scene the rename rewrites: keeps the edit and the new reference', async () => {
    const { r, saved } = await renameWhile('sdf/sphere.glsl', 'ball.glsl', () =>
      saveScene(scenes, 'b', scene('sphere.glsl', 'cube.glsl')),
    );
    await saved;
    expect(r).toMatchObject({ ok: true, refs: { failed: [] } });
    expect(mapsOf('scenes/b.scene.json')).toEqual(['ball.glsl', 'cube.glsl']);
  });

  it("SV1: the rename's own write of a loaded scene is no outside change; one that was made is", async () => {
    await loadScene(scenes, 'b', async () => null);
    const ref = await renameWhile('sdf/sphere.glsl', 'ball.glsl', () =>
      saveScene(scenes, 'b', scene('sphere.glsl', 'cube.glsl')),
    );
    expect(await ref.saved).toEqual({});
    expect(mapsOf('scenes/b.scene.json')).toEqual(['ball.glsl', 'cube.glsl']);
    put('scenes/b.scene.json', serializeSceneFile(scene('ball.glsl')));
    const outside = await renameWhile('sdf/ball.glsl', 'orb.glsl', () =>
      saveScene(scenes, 'b', scene('ball.glsl', 'cube.glsl')),
    );
    expect(await outside.saved).toMatchObject({ conflict: { problem: null } });
    expect(mapsOf('scenes/b.scene.json')).toEqual(['orb.glsl']);
  });

  it('SV1: of the open scene, whose file the rename leaves alone: no outside change either', async () => {
    put('scenes/c.scene.json', serializeSceneFile(scene('sphere.glsl'))); // the one it rewrites
    host = { ...host, sceneGuard: (fn) => fn(['b']) };
    await loadScene(scenes, 'b', async () => null);
    const { r, saved } = await renameWhile('sdf/sphere.glsl', 'ball.glsl', () =>
      saveScene(scenes, 'b', scene('sphere.glsl', 'cube.glsl')),
    );
    expect(r).toMatchObject({ ok: true, refs: { openReferrers: ['b'] } });
    expect(await saved).toEqual({});
    expect(mapsOf('scenes/b.scene.json')).toEqual(['ball.glsl', 'cube.glsl']);
  });

  it('of an effect whose module file is renamed: keeps the edit and the new reference', async () => {
    const effect = (more: object) => JSON.stringify({ update: [{ module: 'wind.glsl' }], ...more });
    put('vfx/wind.glsl', '//');
    put('vfx/e.vfx.json', effect({}));
    const { saved } = await renameWhile('vfx/wind.glsl', 'gust.glsl', () =>
      saveSketchFiles(files, 'vfx', effect({ capacity: 5 }), 'e.vfx.json'),
    );
    await saved;
    expect(json('vfx/e.vfx.json')).toEqual({ update: [{ module: 'gust.glsl' }], capacity: 5 });
  });

  it('a compare-and-write follows too; one made from another text is refused', async () => {
    const good = await renameWhile('post/a.post.json', 'b.post.json', () =>
      replaceSketchFiles(files, 'post', 'a.post.json', doc('a', { mix: 1 }), doc('a')),
    );
    expect(await good.saved).toEqual({ ok: true });
    expect(json('post/b.post.json')).toMatchObject({ id: 'b', mix: 1 });
    const stale = await renameWhile('post/b.post.json', 'c.post.json', () =>
      replaceSketchFiles(files, 'post', 'b.post.json', doc('b', { mix: 2 }), doc('b')),
    );
    expect(await stale.saved).toEqual({ ok: false, current: read('post/c.post.json') });
    expect(json('post/c.post.json')).toMatchObject({ id: 'c', mix: 1 });
    expect(readdirSync(at('post')).sort()).toEqual(['c.post.json', 'glow.glsl']);
  });

  it('MS1: compare-and-writes right after a rename, from texts older than it: no conflict', async () => {
    const effect = (module: string, capacity: number) =>
      JSON.stringify({ update: [{ module }], capacity });
    put('vfx/wind.glsl', '//');
    put('vfx/e.vfx.json', effect('wind.glsl', 1));
    await renameItem(host, 'vfx/wind.glsl', 'gust.glsl');
    const step = (to: number, from: number) =>
      replaceSketchFiles(
        files,
        'vfx',
        'e.vfx.json',
        effect('wind.glsl', to),
        effect('wind.glsl', from),
      );
    expect(await step(2, 1)).toEqual({ ok: true });
    expect(await step(3, 2)).toEqual({ ok: true });
    expect(json('vfx/e.vfx.json')).toEqual({ update: [{ module: 'gust.glsl' }], capacity: 3 });
    // an outside edit after the rename is still one
    put('vfx/e.vfx.json', effect('gust.glsl', 9));
    expect(await step(4, 3)).toEqual({ ok: false, current: effect('gust.glsl', 9) });
  });

  it('that was changed by the rename is told to the listeners', async () => {
    await loadSketchFiles(files, 'post', 'a.post.json');
    const seen: string[] = [];
    await watchSketchFiles(files, 'post', (c) => seen.push(c.text), 'a.post.json');
    const { saved } = await renameWhile('post/glow.glsl', 'shine.glsl', () =>
      saveSketchFiles(files, 'post', doc('a', { mix: 0.5 }), 'a.post.json'),
    );
    await saved;
    await expect.poll(() => seen.at(-1)).toBe(read('post/a.post.json'));
  });

  it('is refused when the new name is not one the app saves', async () => {
    put('scenes/b.scene.json', serializeSceneFile(scene()));
    const txt = renameItem(host, 'sdf/sphere.glsl', 'old.txt');
    await held();
    const saved = saveSketchFiles(files, 'sdf', '// v2', 'sphere.glsl');
    saved.catch(() => undefined);
    expect(await txt).toMatchObject({ ok: true });
    await expect(saved).rejects.toThrow(/renamed to sdf\/old\.txt meanwhile/);
    expect(existsSync(at('sdf/sphere.glsl'))).toBe(false);
  });

  it('is refused when the renamed file took its name', async () => {
    const { saved } = await renameWhile('sdf/sphere.glsl', 'ball.glsl', async () => {
      await saveSketchFiles(files, 'sdf', '// other', 'ball.glsl');
    });
    await expect(saved).rejects.toThrow(/sdf\/sphere\.glsl was renamed to sdf\/ball\.glsl/);
    expect(read('sdf/ball.glsl')).toBe('// v1');
  });

  it('a load of the old name does not create it again', async () => {
    let load: Promise<string> | undefined;
    await renameWhile('post/glow.glsl', 'shine.glsl', () => {
      load = loadSketchFiles(files, 'post', 'glow.glsl', '// default');
      return load;
    });
    await expect(load).rejects.toThrow(/ENOENT/);
    expect(existsSync(at('post/glow.glsl'))).toBe(false);
    expect(read('post/shine.glsl')).toBe('// v1');
  });
});

describe('the hold', () => {
  it('waits for the saves asked before the operation', async () => {
    const saved = saveSketchFiles(files, 'post', doc('a', { mix: 1 }), 'a.post.json');
    const r = renameItem(host, 'post/a.post.json', 'b.post.json');
    await Promise.all([saved, r]);
    expect(readdirSync(at('post')).sort()).toEqual(['b.post.json', 'glow.glsl']);
    expect(json('post/b.post.json')).toMatchObject({ id: 'b', mix: 1 });
  });

  it('ends when the rename is refused or throws: the save goes to the old name', async () => {
    const refused = renameItem(host, 'sdf/sphere.glsl', 'a b.glsl'); // the scene could not follow
    await held();
    const one = saveSketchFiles(files, 'sdf', '// v2', 'sphere.glsl');
    expect(await refused).toMatchObject({ ok: false });
    await one;
    expect(read('sdf/sphere.glsl')).toBe('// v2');
    const thrown = renameItem({ ...host, root: '/nowhere' }, 'sdf/sphere.glsl', 'ball.glsl');
    thrown.catch(() => undefined);
    await held();
    const two = saveSketchFiles(files, 'sdf', '// v3', 'sphere.glsl');
    await thrown.catch(() => undefined);
    await two;
    expect(read('sdf/sphere.glsl')).toBe('// v3');
    expect(gate).toMatchObject({ hold: null, waiting: [], changes: [] });
  });

  it('a rename that throws after the file moved still sends the waiting save to the new name', async () => {
    put(
      'project.json',
      serializeProjectFile({
        ...newProject('p'),
        settings: { midi: { targets: { 1: 'post.a.mix' } } },
      }),
    );
    let saved: Promise<void> | undefined;
    const r = renameItem(
      {
        ...host,
        midiTargetsChanged: () => {
          saved = saveSketchFiles(files, 'post', doc('a', { mix: 1 }), 'a.post.json');
          throw new Error('boom');
        },
      },
      'post/a.post.json',
      'b.post.json',
    );
    await expect(r).rejects.toThrow('boom');
    await saved;
    expect(json('post/b.post.json')).toMatchObject({ id: 'b', mix: 1 });
    expect(existsSync(at('post/a.post.json'))).toBe(false);
    expect(gate.hold).toBeNull();
  });

  it('two renames in a row: a save asked during the first goes to its name, then the second', async () => {
    let second: Promise<unknown> | undefined;
    const { saved } = await renameWhile('post/a.post.json', 'b.post.json', () => {
      second = renameItem(host, 'post/b.post.json', 'c.post.json');
      return saveSketchFiles(files, 'post', doc('a', { mix: 1 }), 'a.post.json');
    });
    await saved;
    expect(await second).toMatchObject({ ok: true });
    expect(json('post/c.post.json')).toMatchObject({ id: 'c', mix: 1 });
    expect(readdirSync(at('post')).sort()).toEqual(['c.post.json', 'glow.glsl']);
  });
});

describe('a save asked during a Delete', () => {
  it('of the deleted file is refused, another one does not wait', async () => {
    let gone: Promise<void> | undefined;
    const r = await trashItems(
      {
        ...host,
        trash: async (abs) => {
          gone = saveSketchFiles(files, 'post', '// v2', 'glow.glsl');
          gone.catch(() => undefined);
          await saveSketchFiles(files, 'sdf', '// v2', 'sphere.glsl');
          await sleep(60);
          rmSync(abs, { recursive: true });
          await sleep(20);
        },
      },
      ['post'],
    );
    expect(r).toMatchObject({ ok: true });
    await expect(gone).rejects.toThrow(/post\/glow\.glsl was moved to the trash/);
    expect(existsSync(at('post'))).toBe(false);
    expect(read('sdf/sphere.glsl')).toBe('// v2');
  });

  it('that fails lets the save through', async () => {
    let saved: Promise<void> | undefined;
    const r = await trashItems(
      {
        ...host,
        trash: async () => {
          saved = saveSketchFiles(files, 'post', '// v2', 'glow.glsl');
          throw new Error('no trash');
        },
      },
      ['post/glow.glsl'],
    );
    expect(r).toMatchObject({ ok: false });
    await saved;
    expect(read('post/glow.glsl')).toBe('// v2');
  });
});

it('a save starts at once when nothing holds it', () => {
  let started = false;
  void runWrite(gate, 'sdf/sphere.glsl', async () => void (started = true));
  expect(started).toBe(true);
});
