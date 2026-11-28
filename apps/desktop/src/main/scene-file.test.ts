import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_SCENE_FILE_BYTES, defaultScene, parseSceneFile, type Scene } from '@render-riff/scene';
import { readSceneFile, sceneBackupPath, scenePath, writeSceneFile } from './scene-file';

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
  version: 1,
  entities: [
    {
      id: 'cube-1',
      name: 'Cube',
      parent: null,
      transform: { t: [0, 1, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
      components: { mesh: { primitive: 'cube', color: [1, 0, 0] } },
    },
  ],
};
const noLastGood = async () => null;

describe('scene file (SC01)', () => {
  it('lives at <root>/scenes/<name>.scene.json; names cannot escape', () => {
    expect(scenePath('/r', 'main')).toBe(join('/r', 'scenes', 'main.scene.json'));
    expect(() => scenePath('/r', '../x')).toThrow(/invalid scene name/);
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
    ['newer', JSON.stringify({ kind: 'render-riff.scene', version: 9, scene: cube })],
    [
      'invalid (parent cycle)',
      JSON.stringify({
        kind: 'render-riff.scene',
        version: 1,
        scene: { version: 1, entities: [{ ...cube.entities[0], parent: 'cube-1' }] },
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

  it('without a last-good scene a bad file starts from the default scene (SC05)', async () => {
    const path = scenePath(tmp(), 'main');
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, 'garbage');
    const r = await readSceneFile(path, 'main', noLastGood, () => {});
    expect(r).toMatchObject({ origin: 'default', scene: defaultScene() });
    expect(r.problem).toBeTruthy();
    expect(existsSync(sceneBackupPath(path))).toBe(true);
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
