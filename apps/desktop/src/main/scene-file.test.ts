import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MAX_SCENE_FILE_BYTES,
  POST_PROCESS_ACTOR,
  defaultScene,
  parseSceneFile,
  postVolumeValues,
  type Scene,
} from '@render-riff/scene';
import { DEFAULT_SCENE_V1, legacyDefaultScene } from '@render-riff/scene/src/fixtures-v1';
import { readSceneFile, sceneBackupPath, scenePath, writeSceneFile } from './scene-file';
import { roleTypeOf, rot, testEntity } from '@render-riff/scene/src/test-builders';

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'rr-scene-file-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const cube: Scene = {
  version: 8,
  entities: [
    testEntity({
      id: 'cube-1',
      name: 'Cube',
      parent: null,
      transform: { t: [0, 1, 0], r: rot(), s: [1, 1, 1] },
      role: 'mesh',
      sub: 'cube',
      data: { color: [1, 0, 0] },
      components: [],
    }),
  ],
};
const noLastGood = async () => null;

describe('scene file (SC01)', () => {
  it('lives at <root>/scenes/<name>.scene.json; names cannot escape', () => {
    expect(scenePath('/r', 'main')).toBe(join('/r', 'scenes', 'main.scene.json'));
    expect(() => scenePath('/r', '../x')).toThrow(/invalid scene name/);
  });

  it('A401: a version-1 file migrates (origin file, migratedFrom 1); the old file is kept once', async () => {
    const root = tmp();
    const path = scenePath(root, 'main');
    mkdirSync(join(path, '..'), { recursive: true });
    const v1 = JSON.stringify({ kind: 'render-riff.scene', version: 1, scene: DEFAULT_SCENE_V1 });
    writeFileSync(path, v1);
    const logs: string[] = [];
    const r = await readSceneFile(path, 'main', noLastGood, (m) => logs.push(m));
    expect(r).toEqual({
      name: 'main',
      scene: legacyDefaultScene(),
      origin: 'file',
      migratedFrom: 1,
    });
    expect(readFileSync(path, 'utf8')).toBe(v1); // the editor's save replaces it, not the load
    expect(readFileSync(`${path}.v1`, 'utf8')).toBe(v1);
    expect(logs.join('\n')).toMatch(/version 1: migrated/);
    // a second load (before the save) does not replace the kept copy
    writeFileSync(`${path}.v1`, 'first copy');
    await readSceneFile(path, 'main', noLastGood, () => {});
    expect(readFileSync(`${path}.v1`, 'utf8')).toBe('first copy');
  });

  it('P401: a version-3 file gets a Post Process Volume from the migration input (read only then)', async () => {
    const root = tmp();
    const path = scenePath(root, 'main');
    mkdirSync(join(path, '..'), { recursive: true });
    const v3 = {
      version: 3,
      entities: defaultScene().entities.filter((e) => roleTypeOf(e) !== POST_PROCESS_ACTOR),
    };
    writeFileSync(path, JSON.stringify({ kind: 'render-riff.scene', version: 2, scene: v3 }));
    let asked = 0;
    const r = await readSceneFile(
      path,
      'main',
      noLastGood,
      () => {},
      () => {
        asked++;
        return Promise.resolve({ postValues: { 'bloom.intensity': 2.5 } });
      },
    );
    expect(r.origin === 'file' && r.migratedFrom).toBe(3);
    const vol = r.scene.entities.find((e) => roleTypeOf(e) === POST_PROCESS_ACTOR)!;
    expect(postVolumeValues(vol).values['bloom.intensity']).toBe(2.5);
    expect(asked).toBe(1);
    // a current file never asks
    await writeSceneFile(path, defaultScene());
    await readSceneFile(
      path,
      'main',
      noLastGood,
      () => {},
      () => {
        asked++;
        return Promise.resolve({});
      },
    );
    expect(asked).toBe(1);
  });

  it('a missing file is created with the default scene', async () => {
    const path = scenePath(tmp(), 'main');
    const r = await readSceneFile(path, 'main', noLastGood);
    // SC02: the particles / grid / capture source entities
    expect(r).toEqual({ name: 'main', scene: defaultScene(), origin: 'created' });
    expect(parseSceneFile(readFileSync(path, 'utf8'))).toEqual({ ok: true, scene: r.scene });
  });

  it('round-trips through write / read (atomic: no temp file left)', async () => {
    const root = tmp();
    const path = scenePath(root, 'main');
    await writeSceneFile(path, cube);
    expect(await readSceneFile(path, 'main', noLastGood)).toEqual({
      name: 'main',
      scene: cube,
      origin: 'file',
    });
    expect(readdirSync(join(root, 'scenes'))).toEqual(['main.scene.json']);
  });

  it.each([
    ['corrupt', '{ nope'],
    ['foreign', JSON.stringify({ hello: 1 })],
    [
      'invalid (parent cycle)',
      JSON.stringify({
        kind: 'render-riff.scene',
        version: 2,
        scene: { version: 8, entities: [{ ...cube.entities[0], parent: 'cube-1' }] },
      }),
    ],
    [
      // V6R01: main knows the built-in extensions' types (iPhone Source is a primary type)
      'invalid (two primaries: Mesh + iPhone Source)',
      JSON.stringify({
        kind: 'render-riff.scene',
        version: 2,
        scene: {
          version: 8,
          entities: [
            {
              ...cube.entities[0],
              components: [
                ...cube.entities[0]!.components,
                { id: 'c-iphoneSource', type: 'iphoneSource', data: { enabled: true } },
              ],
            },
          ],
        },
      }),
    ],
  ])('a %s file is kept as .bad and the editor starts from last-good', async (_what, text) => {
    const path = scenePath(tmp(), 'main');
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, text);
    const logs: string[] = [];
    const r = await readSceneFile(
      path,
      'main',
      async () => cube,
      (m) => logs.push(m),
    );
    expect(r.origin).toBe('last-good');
    expect(r.scene).toEqual(cube);
    expect(r.problem).toBeTruthy();
    expect(readFileSync(sceneBackupPath(path), 'utf8')).toBe(text);
    expect(readFileSync(path, 'utf8')).toBe(text); // the next save replaces it, not the load
    expect(logs.join('\n')).toMatch(/kept a copy/);
  });

  it('a symlink at <file>.bad is not written through; the file is kept and not saved over', async () => {
    const path = scenePath(tmp(), 'main');
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, '{ nope');
    const victim = join(path, '..', 'victim.txt');
    symlinkSync(victim, sceneBackupPath(path)); // dangling
    const r = await readSceneFile(
      path,
      'main',
      async () => cube,
      () => {},
    );
    expect(r.origin).toBe('unreadable');
    expect(existsSync(victim)).toBe(false);
  });

  it('without a last-good scene a bad file starts from the default scene (SC05)', async () => {
    const path = scenePath(tmp(), 'main');
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, 'garbage');
    const r = await readSceneFile(path, 'main', noLastGood, () => {});
    expect(r).toMatchObject({ origin: 'default', scene: defaultScene() });
    expect(r.problem).toBeTruthy();
    expect(existsSync(sceneBackupPath(path))).toBe(true);
  });

  // R411 (review 4b A2): a file that cannot be read may be fine (permissions, a lock held by
  // another process on Windows, EMFILE): it must not be treated as corrupt and saved over.
  const posixNonRoot = process.platform !== 'win32' && process.getuid?.() !== 0;
  it.runIf(posixNonRoot)('an unreadable file is kept as it is and marked unreadable', async () => {
    const path = scenePath(tmp(), 'main');
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, JSON.stringify({ kind: 'render-riff.scene', version: 2, scene: cube }));
    chmodSync(path, 0o000);
    try {
      const logs: string[] = [];
      const r = await readSceneFile(
        path,
        'main',
        async () => cube,
        (m) => logs.push(m),
      );
      expect(r.origin).toBe('unreadable');
      expect(r.scene).toEqual(cube); // shown, not saved
      expect(r.problem).toMatch(/could not be read/);
      expect(existsSync(sceneBackupPath(path))).toBe(false);
      expect(logs.join('\n')).toMatch(/not saved over/);
    } finally {
      chmodSync(path, 0o644);
    }
  });
  it.runIf(posixNonRoot)(
    'a bad file whose .bad copy cannot be made is not saved over either',
    async () => {
      const path = scenePath(tmp(), 'main');
      const dir = join(path, '..');
      mkdirSync(dir, { recursive: true });
      writeFileSync(path, '{ nope');
      chmodSync(dir, 0o555); // readable, but no new file (the .bad copy) can be made
      try {
        const r = await readSceneFile(path, 'main', noLastGood, () => {});
        expect(r.origin).toBe('unreadable');
        expect(r.scene).toEqual(defaultScene());
        expect(r.problem).toMatch(/unusable/);
      } finally {
        chmodSync(dir, 0o755);
      }
    },
  );

  // DA1: the editor saves a migrated scene over the file at once, so the copy must exist
  it.runIf(posixNonRoot)('an older file whose copy cannot be made is not saved over', async () => {
    const path = scenePath(tmp(), 'main');
    const dir = join(path, '..');
    mkdirSync(dir, { recursive: true });
    const v1 = JSON.stringify({ kind: 'render-riff.scene', version: 1, scene: DEFAULT_SCENE_V1 });
    writeFileSync(path, v1);
    chmodSync(dir, 0o555);
    try {
      const r = await readSceneFile(path, 'main', noLastGood, () => {});
      expect(r.origin).toBe('unreadable');
      expect(r.migratedFrom).toBeUndefined();
      expect(r.problem).toMatch(/version 1.*copy/);
      expect(r.scene.entities.length).toBeGreaterThan(0); // the migrated scene is shown
      expect(readFileSync(path, 'utf8')).toBe(v1);
    } finally {
      chmodSync(dir, 0o755);
    }
  });

  it.each([
    ['envelope', { kind: 'render-riff.scene', version: 99, scene: cube }],
    ['scene', { kind: 'render-riff.scene', version: 3, scene: { ...cube, version: 99 } }],
  ])('a file of a newer %s version is not saved over', async (_what, file) => {
    const path = scenePath(tmp(), 'main');
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, JSON.stringify(file));
    const r = await readSceneFile(
      path,
      'main',
      async () => cube,
      () => {},
    );
    expect(r).toMatchObject({ origin: 'unreadable', scene: cube });
    expect(r.problem).toMatch(/newer .*version 99.*newer RenderRiff/);
    expect(readFileSync(path, 'utf8')).toBe(JSON.stringify(file));
    expect(existsSync(sceneBackupPath(path))).toBe(false);
  });

  it('an oversized file is not read', async () => {
    const path = scenePath(tmp(), 'main');
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, ' '.repeat(MAX_SCENE_FILE_BYTES + 1));
    const r = await readSceneFile(path, 'main', noLastGood, () => {});
    expect(r.origin).toBe('default');
    expect(r.scene).toEqual(defaultScene());
    expect(r.problem).toMatch(/too large/);
  });
});
