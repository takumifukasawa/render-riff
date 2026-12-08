import { describe, expect, it } from 'vitest';
import type { SceneLoadResult } from '../../../shared/preload-api';
import {
  createSceneFlowGuard,
  newSceneNameProblem,
  runNewScene,
  runSceneOpen,
  sceneNameOfPath,
  sceneFlowTarget,
  scenePathOfName,
  subscribeSceneFlow,
  type SceneOpenDeps,
} from './scene-open';

const loaded = (name: string): SceneLoadResult => ({
  name,
  scene: { version: 7, entities: [] },
  origin: 'file',
});

function fakeDeps(over: Partial<SceneOpenDeps> = {}) {
  const log: string[] = [];
  let playing = true;
  const d: SceneOpenDeps = {
    current: () => 'main',
    busy: () => null,
    playing: () => playing,
    stop: () => {
      log.push('stop');
      playing = false;
    },
    flushScene: async () => {
      log.push('flush');
      return true;
    },
    confirm: async (m) => {
      log.push(`confirm:${m}`);
      return false;
    },
    list: async () => ['main', 'two', 'three', 'fresh', 'x'],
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
  it('flushes the autosave, loads, stops Play, applies, then remembers (in that order)', async () => {
    // PF02 C4: Play runs on until the other scene is loaded; the stop and the apply are one task
    const { d, log } = fakeDeps();
    expect(await runSceneOpen(d, 'scenes/two.scene.json')).toEqual({ ok: true, name: 'two' });
    expect(log).toEqual(['flush', 'load:two', 'stop', 'apply:two', 'remember:two']);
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
      'confirm:The scene could not be saved. Open two anyway and lose the unsaved scene edits?',
    ]);
  });

  it('a failed scene write, yes = the other scene opens', async () => {
    const { d, log } = fakeDeps({ flushScene: async () => false, confirm: async () => true });
    expect(await runSceneOpen(d, 'scenes/two.scene.json')).toEqual({ ok: true, name: 'two' });
    expect(log).toEqual(['load:two', 'stop', 'apply:two', 'remember:two']);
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
    expect(log).toEqual(['flush']); // PF02 C4: Play was not stopped for an open that failed
  });

  it('a failed remember still opens the scene', async () => {
    const { d } = fakeDeps({
      remember: async () => {
        throw new Error('ro');
      },
    });
    expect(await runSceneOpen(d, 'scenes/two.scene.json')).toEqual({ ok: true, name: 'two' });
  });

  it('one flow at a time: a second open of another scene while the first runs is refused quietly', async () => {
    let release = () => {};
    const gate = new Promise<boolean>((r) => {
      release = () => r(true);
    });
    const { d } = fakeDeps({ flushScene: () => gate });
    const first = runSceneOpen(d, 'scenes/two.scene.json');
    expect(await runSceneOpen(d, 'scenes/three.scene.json')).toEqual({
      ok: false,
      reason: 'another scene is being opened',
      quiet: true,
    });
    release();
    expect(await first).toEqual({ ok: true, name: 'two' });
    expect(d.guard.running).toBe(false);
  });

  it('PF02 C6: a repeat of the open in flight joins it (one load, quiet ok); the flow is observable', async () => {
    let release = () => {};
    const gate = new Promise<boolean>((r) => {
      release = () => r(true);
    });
    const { d, log } = fakeDeps({ flushScene: () => gate });
    const seen: (string | null)[] = [];
    subscribeSceneFlow(d.guard, () => seen.push(sceneFlowTarget(d.guard)));
    const first = runSceneOpen(d, 'scenes/two.scene.json');
    const again = runSceneOpen(d, 'scenes/two.scene.json');
    expect(sceneFlowTarget(d.guard)).toBe('two');
    await Promise.resolve();
    release();
    expect(await first).toEqual({ ok: true, name: 'two' });
    expect(await again).toEqual({ ok: true, name: 'two', quiet: true });
    expect(log.filter((l) => l.startsWith('load:'))).toEqual(['load:two']);
    expect(seen).toEqual(['two', null]);
  });

  it('PF02 C3: refused while a drag / Pilot transaction is open (nothing flushed or stopped)', async () => {
    const { d, log } = fakeDeps({ busy: () => 'a drag is in progress; release the mouse first' });
    expect(await runSceneOpen(d, 'scenes/two.scene.json')).toEqual({
      ok: false,
      reason: 'a drag is in progress; release the mouse first',
    });
    expect(await runNewScene(d, 'fresh', ['main'])).toMatchObject({ ok: false });
    expect(log).toEqual([]);
  });

  it('PF02 C5: before the page scene booted: a reason, nothing runs', async () => {
    const { d, log } = fakeDeps({ current: () => null });
    expect(await runSceneOpen(d, 'scenes/two.scene.json')).toEqual({
      ok: false,
      reason: 'the scene is still loading; try again in a moment',
    });
    expect(log).toEqual([]);
  });

  it('PF02 C5: an apply that throws resolves with its reason (no rejection)', async () => {
    const { d } = fakeDeps({
      apply: () => {
        throw new Error('the scene is not loaded yet');
      },
    });
    expect(await runSceneOpen(d, 'scenes/two.scene.json')).toEqual({
      ok: false,
      reason: 'the scene is not loaded yet',
    });
    expect(d.guard.running).toBe(false);
  });

  it('PF02 F5: a name that vanished from scenes/ is a reason, never loaded (no default re-created)', async () => {
    const { d, log } = fakeDeps({ list: async () => ['main'] });
    expect(await runSceneOpen(d, 'scenes/two.scene.json')).toEqual({
      ok: false,
      reason: 'scenes/two.scene.json no longer exists (renamed or deleted?)',
    });
    expect(log).toEqual([]);
  });

  it('PF02 F3: the question names the action of its yes button', async () => {
    const asked: string[] = [];
    const { d } = fakeDeps({
      flushScene: async () => false,
      confirm: async (m, ok) => {
        asked.push(`${m} [${ok}]`);
        return false;
      },
    });
    await runSceneOpen(d, 'scenes/two.scene.json');
    expect(asked).toEqual([
      'The scene could not be saved. Open two anyway and lose the unsaved scene edits? [Open two]',
    ]);
  });
});

describe('New Scene (PB03)', () => {
  it('creates the file, then opens it like any scene', async () => {
    const { d, log } = fakeDeps({ playing: () => false });
    expect(await runNewScene(d, 'fresh', ['main'])).toEqual({ ok: true, name: 'fresh' });
    // a just-created scene skips the exists check (the list may not show it yet)
    const { d: d2 } = fakeDeps({ playing: () => false, list: async () => ['main'] });
    expect(await runNewScene(d2, 'fresh', ['main'])).toEqual({ ok: true, name: 'fresh' });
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
