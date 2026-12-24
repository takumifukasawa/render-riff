import { app, ipcMain } from 'electron';
import { isSceneName, validateScene, type Scene } from '@render-riff/scene';
import './scene-registry'; // V6R01: the built-in extensions' scene types
import { CHANNELS } from '../shared/channels';
import type { SceneLoadResult } from '../shared/preload-api';
import { SCENE_SAVE_MODES, type SceneSaveMode } from '../shared/scene-save';
import { guardedHandle } from './ipc-guard';
import { lastGoodFile, readLastGood } from './last-good-file';
import {
  createOpenSceneGuard,
  exclusiveOpenSceneGuard,
  loadOpenSceneGuard,
  rememberOpenSceneGuard,
} from './project-files-open-scene';
import { assertRealInside } from './project-root';
import { createSceneFile, listSceneNames, resolveOpenScene, scenePath } from './scene-file';
import { createSceneSaves, loadScene, saveScene, scenesSettled } from './scene-save';
import { projectStatePath, readProjectViewState, writeProjectViewState } from './scene-state';
import type { WriteGate } from './write-gate';

function assertSceneName(name: unknown): asserts name is string {
  if (!isSceneName(name)) throw new Error('invalid scene name');
}

function sceneSaveMode(mode: unknown): SceneSaveMode {
  if (mode === undefined) return 'save';
  const m = SCENE_SAVE_MODES.find((x) => x === mode);
  if (m === undefined) throw new Error('invalid scene save mode');
  return m;
}

/**
 * Scene file IPC (SC01, decision 0014): the editor window owns the authored scene and reads /
 * writes `<project folder>/scenes/<name>.scene.json` (PJ01: `root` = main/project.ts
 * `projectRoot()`; the e2e fixtures move it with the override variable). Editor role only (role-checked per channel:
 * main/editor-ipc-roles.test.ts). A save validates the scene before the disk is touched and writes
 * the serialized envelope, never the raw payload; saves to one file are serialized. SV1: a save
 * finds a file changed outside the app and answers `conflict` (scene-save.ts).
 */
export type SceneIpc = {
  /**
   * PB04 / PF01: run a Project panel Rename / Delete with the scenes it must not touch: the one
   * `scene:load` last served (main's own record), the one the editor confirmed (`scene:remember`,
   * `scene:open-name`), else the one the project would open. Runs in the queue scene loads use
   * (project-files-open-scene.ts), so it cannot interleave with a scene open.
   */
  sceneGuard<T>(fn: (openScenes: readonly string[]) => Promise<T>): Promise<T>;
  /** SV1: whether a save has not ended, and the end of those (a quit waits for it). */
  saving(): boolean;
  settled(): Promise<void>;
};

export function registerSceneIpc(root: () => string, gate: WriteGate): SceneIpc {
  const saves = createSceneSaves(root, gate);
  const guard = createOpenSceneGuard();
  // RV01: this project's last-good only (another project's scene is never a fallback here)
  const lastGood = async () => readLastGood(await lastGoodFile(app.getPath('userData'), root()));
  const lastGoodScene = (name: string) => async (): Promise<Scene | null> => {
    const lg = await lastGood();
    return lg?.scene?.name === name ? lg.scene.scene : null;
  };
  guardedHandle(
    ipcMain,
    CHANNELS.sceneLoad,
    async (_e, name: unknown): Promise<SceneLoadResult> => {
      assertSceneName(name);
      // PF01: in the open-scene queue (never interleaved with a Rename / Delete); `name` is the
      // scene main served once the read resolves
      return loadOpenSceneGuard(guard, name, () =>
        // P401: a v3 file gets a Post Process Volume holding the post values the app had
        loadScene(saves, name, lastGoodScene(name), async () => ({
          postValues: (await lastGood())?.params ?? {},
        })),
      );
    },
    ['editor'],
  );
  guardedHandle(
    ipcMain,
    CHANNELS.sceneSave,
    (_e, name: unknown, scene: unknown, mode: unknown) => {
      assertSceneName(name);
      const how = sceneSaveMode(mode);
      const v = validateScene(scene); // before the disk is touched
      if (!v.ok) throw new Error(`invalid scene: ${v.problem}`);
      return saveScene(saves, name, v.scene, how);
    },
    ['editor'],
  );
  // PB03: the open scene of the project, remembered per project on this machine (userData)
  const statePath = () => projectStatePath(app.getPath('userData'), root());
  guardedHandle(
    ipcMain,
    CHANNELS.sceneList,
    async () => {
      await assertRealInside(root(), scenePath(root(), 'main'));
      return listSceneNames(root());
    },
    ['editor'],
  );
  const resolveOpen = async () =>
    resolveOpenScene(root(), (await readProjectViewState(statePath())).openScene);
  guardedHandle(
    ipcMain,
    CHANNELS.sceneOpenName,
    async () => {
      const r = await resolveOpen();
      rememberOpenSceneGuard(guard, r.name);
      return r;
    },
    ['editor'],
  );
  let remembering: Promise<unknown> = Promise.resolve();
  guardedHandle(
    ipcMain,
    CHANNELS.sceneRemember,
    (_e, name: unknown) => {
      assertSceneName(name);
      rememberOpenSceneGuard(guard, name); // adds protection only (PF01: main trusts what it served)
      const next = remembering
        .catch(() => {})
        .then(() => writeProjectViewState(statePath(), { openScene: name }));
      remembering = next;
      return next;
    },
    ['editor'],
  );
  guardedHandle(
    ipcMain,
    CHANNELS.sceneCreate,
    async (_e, name: unknown) => {
      assertSceneName(name);
      await assertRealInside(root(), scenePath(root(), name));
      await createSceneFile(root(), name);
    },
    ['editor'],
  );
  return {
    sceneGuard: (fn) => exclusiveOpenSceneGuard(guard, async () => (await resolveOpen()).name, fn),
    saving: () => saves.pending.size > 0,
    settled: () => scenesSettled(saves),
  };
}
