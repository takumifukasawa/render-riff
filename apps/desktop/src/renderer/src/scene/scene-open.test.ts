import { describe, expect, it } from 'vitest';
import type { SceneLoadResult } from '../../../shared/preload-api';
import {
  createSceneFlowGuard,
  newSceneNameProblem,
  runNewScene,
  runSceneOpen,
  sceneNameOfPath,
  scenePathOfName,
  type SceneOpenDeps,
} from './scene-open';

const loaded = (name: string): SceneLoadResult => ({
  name,
  scene: { version: 4, entities: [] },
  origin: 'file',
});

function fakeDeps(over: Partial<SceneOpenDeps> = {}) {
  const log: string[] = [];
  let playing = true;
  const d: SceneOpenDeps = {
    current: () => 'main',
    playing: () => playing,
    stop: () => {
      log.push('stop');
      playing = false;
    },
    flushScene: async () => {
      log.push('flush');
      return true;
    },
    confirm: (m) => {
      log.push(`confirm:${m}`);
      return false;
    },
    load: async (name) => {
      log.push(`load:${name}`);
      return loaded(name);
    },
    apply: (l) => log.push(`apply:${l.name}`),
    remember: async (name) => {
      log.push(`remember:${name}`);
    },
    create: async (name) => {
      log.push(`create:${name}`);
    },
    guard: createSceneFlowGuard(),
    ...over,
  };
  return { d, log };
}

describe('scene paths (PB03)', () => {
  it('scenes/<name>.scene.json <-> name; anything else is not a scene to open', () => {
    expect(sceneNameOfPath('scenes/stage2.scene.json')).toBe('stage2');
    expect(sceneNameOfPath('scenes\\stage2.scene.json')).toBe('stage2');
    expect(sceneNameOfPath('scenes/sub/x.scene.json')).toBeNull();
    expect(sceneNameOfPath('other/x.scene.json')).toBeNull();
    expect(sceneNameOfPath('scenes/bad name.scene.json')).toBeNull();
    expect(sceneNameOfPath('scenes/x.json')).toBeNull();
    expect(scenePathOfName('stage2')).toBe('scenes/stage2.scene.json');
  });

  it('a new scene name must be a valid, unused name', () => {
    expect(newSceneNameProblem('fresh', ['main'])).toBeNull();
    expect(newSceneNameProblem('', ['main'])).toMatch(/type a scene name/);
    expect(newSceneNameProblem('a b', ['main'])).toMatch(/letters, digits/);
    expect(newSceneNameProblem('main', ['main'])).toMatch(/already exists/);
  });
});

describe('opening a scene (PB03)', () => {
  it('stops Play, flushes the autosave, loads, applies, then remembers (in that order)', async () => {
    const { d, log } = fakeDeps();
    expect(await runSceneOpen(d, 'scenes/two.scene.json')).toEqual({ ok: true, name: 'two' });
    expect(log).toEqual(['stop', 'flush', 'load:two', 'apply:two', 'remember:two']);
  });

  it('in Edit nothing is stopped', async () => {
    const { d, log } = fakeDeps({ playing: () => false });
    await runSceneOpen(d, 'scenes/two.scene.json');
    expect(log).toEqual(['flush', 'load:two', 'apply:two', 'remember:two']);
  });

  it('the open scene again is a no-op (ok); a bad path is refused with its reason', async () => {
    const { d, log } = fakeDeps();
    expect(await runSceneOpen(d, 'scenes/main.scene.json')).toEqual({ ok: true, name: 'main' });
    expect(await runSceneOpen(d, 'sdf/sphere.glsl')).toEqual({
      ok: false,
      reason: 'not a scene file (scenes/<name>.scene.json): sdf/sphere.glsl',
    });
    expect(log).toEqual([]);
  });

  it('a failed scene write asks; no = nothing is loaded (the edits stay pending)', async () => {
    const { d, log } = fakeDeps({ flushScene: async () => false });
    const r = await runSceneOpen(d, 'scenes/two.scene.json');
    expect(r).toEqual({ ok: false, reason: 'cancelled: the open scene could not be saved' });
    expect(log).toEqual([
      'stop',
      'confirm:The scene could not be saved. Open two anyway and lose the unsaved scene edits?',
    ]);
  });

  it('a failed scene write, yes = the other scene opens', async () => {
    const { d, log } = fakeDeps({ flushScene: async () => false, confirm: () => true });
    expect(await runSceneOpen(d, 'scenes/two.scene.json')).toEqual({ ok: true, name: 'two' });
    expect(log).toEqual(['stop', 'load:two', 'apply:two', 'remember:two']);
  });

  it('a failed load keeps the open scene (reason returned, nothing applied or remembered)', async () => {
    const { d, log } = fakeDeps({
      load: async () => {
        throw new Error("Error invoking remote method 'scene:load': Error: disk gone");
      },
    });
    expect(await runSceneOpen(d, 'scenes/two.scene.json')).toEqual({
      ok: false,
      reason: 'disk gone',
    });
    expect(log).toEqual(['stop', 'flush']);
  });

  it('a failed remember still opens the scene', async () => {
    const { d } = fakeDeps({
      remember: async () => {
        throw new Error('ro');
      },
    });
    expect(await runSceneOpen(d, 'scenes/two.scene.json')).toEqual({ ok: true, name: 'two' });
  });

  it('one flow at a time: a second open while the first runs is refused', async () => {
    let release = () => {};
    const { d } = fakeDeps({
      flushScene: () =>
        new Promise<boolean>((r) => {
          release = () => r(true);
        }),
    });
    const first = runSceneOpen(d, 'scenes/two.scene.json');
    expect(await runSceneOpen(d, 'scenes/three.scene.json')).toEqual({
      ok: false,
      reason: 'another scene is being opened',
    });
    release();
    expect(await first).toEqual({ ok: true, name: 'two' });
    expect(d.guard.running).toBe(false);
  });
});

describe('New Scene (PB03)', () => {
  it('creates the file, then opens it like any scene', async () => {
    const { d, log } = fakeDeps({ playing: () => false });
    expect(await runNewScene(d, 'fresh', ['main'])).toEqual({ ok: true, name: 'fresh' });
    expect(log).toEqual(['create:fresh', 'flush', 'load:fresh', 'apply:fresh', 'remember:fresh']);
  });

  it('an invalid or taken name creates nothing', async () => {
    const { d, log } = fakeDeps();
    expect(await runNewScene(d, 'main', ['main'])).toMatchObject({ ok: false });
    expect(await runNewScene(d, '../x', ['main'])).toMatchObject({ ok: false });
    expect(log).toEqual([]);
  });

  it('a refused create (exists on disk) is the reason', async () => {
    const { d, log } = fakeDeps({
      create: async () => {
        throw new Error(
          "Error invoking remote method 'scene:create': Error: a scene named x already exists",
        );
      },
    });
    expect(await runNewScene(d, 'x', [])).toEqual({
      ok: false,
      reason: 'a scene named x already exists',
    });
    expect(log).toEqual([]);
  });
});
