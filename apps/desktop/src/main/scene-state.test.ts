import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultScene, parseSceneFile } from '@render-riff/scene';
import { lastGoodKey } from './last-good-name';
import { createSceneFile, listSceneNames, resolveOpenScene, scenePath } from './scene-file';
import {
  parseProjectViewState,
  projectStatePath,
  readProjectViewState,
  serializeProjectViewState,
  writeProjectViewState,
} from './scene-state';

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'rr-scene-state-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const touchScene = (root: string, name: string) => {
  mkdirSync(join(root, 'scenes'), { recursive: true });
  writeFileSync(scenePath(root, name), '{}');
};

describe('per-project view state (PB03)', () => {
  it('lives in userData, keyed like last-good (never in project.json)', () => {
    expect(projectStatePath('/u', '/p/show')).toBe(
      join('/u', 'project-state', `${lastGoodKey('/p/show')}.json`),
    );
    expect(projectStatePath('/u', '/p/a')).not.toBe(projectStatePath('/u', '/p/b'));
  });

  it('round-trips; corrupt / foreign / newer / bad names read as nothing remembered', () => {
    expect(parseProjectViewState(serializeProjectViewState({ openScene: 'stage2' }))).toEqual({
      openScene: 'stage2',
    });
    expect(parseProjectViewState('nope')).toEqual({ openScene: null });
    expect(parseProjectViewState('{"kind":"x","version":1,"openScene":"a"}')).toEqual({
      openScene: null,
    });
    expect(
      parseProjectViewState('{"kind":"render-riff.project-state","version":2,"openScene":"a"}'),
    ).toEqual({ openScene: null });
    expect(
      parseProjectViewState(
        '{"kind":"render-riff.project-state","version":1,"openScene":"../evil"}',
      ),
    ).toEqual({ openScene: null });
  });

  it('writes atomically and reads back; a missing file is nothing remembered', async () => {
    const u = tmp();
    const path = projectStatePath(u, '/p/show');
    expect(await readProjectViewState(path)).toEqual({ openScene: null });
    await writeProjectViewState(path, { openScene: 'b' });
    expect(await readProjectViewState(path)).toEqual({ openScene: 'b' });
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ openScene: 'b' });
  });
});

describe('scene files of a project (PB03)', () => {
  it('lists scenes/*.scene.json with valid names, main first', async () => {
    const root = tmp();
    expect(await listSceneNames(root)).toEqual([]);
    touchScene(root, 'zeta');
    touchScene(root, 'main');
    touchScene(root, 'alpha');
    writeFileSync(join(root, 'scenes', 'bad name.scene.json'), '{}');
    writeFileSync(join(root, 'scenes', 'notes.txt'), '');
    writeFileSync(join(root, 'scenes', 'main.scene.json.bad'), '');
    mkdirSync(join(root, 'scenes', 'dir.scene.json'));
    expect(await listSceneNames(root)).toEqual(['main', 'alpha', 'zeta']);
  });

  it('the open scene: remembered when its file exists, else main with a problem', async () => {
    const root = tmp();
    expect(await resolveOpenScene(root, null)).toEqual({ name: 'main' });
    expect(await resolveOpenScene(root, 'main')).toEqual({ name: 'main' });
    expect(await resolveOpenScene(root, 'gone')).toEqual({
      name: 'main',
      problem: 'scene file scenes/gone.scene.json is missing: opened scenes/main.scene.json',
    });
    touchScene(root, 'two');
    expect(await resolveOpenScene(root, 'two')).toEqual({ name: 'two' });
  });

  it('creates a new scene from the default scene; never overwrites', async () => {
    const root = tmp();
    await createSceneFile(root, 'fresh');
    const r = parseSceneFile(readFileSync(scenePath(root, 'fresh'), 'utf8'));
    expect(r).toEqual({ ok: true, scene: defaultScene() });
    writeFileSync(scenePath(root, 'fresh'), 'mine');
    await expect(createSceneFile(root, 'fresh')).rejects.toThrow(/already exists/);
    expect(readFileSync(scenePath(root, 'fresh'), 'utf8')).toBe('mine');
    await expect(createSceneFile(root, 'a/b')).rejects.toThrow(/invalid scene name/);
  });
});
