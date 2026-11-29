import { app, ipcMain } from 'electron';
import { isSceneName, validateScene, type Scene } from '@render-riff/scene';
import { CHANNELS } from '../shared/channels';
import type { SceneLoadResult } from '../shared/preload-api';
import { guardedHandle } from './ipc-guard';
import { lastGoodFile, readLastGood } from './last-good-file';
import { assertRealInside } from './project-root';
import { readSceneFile, scenePath, writeSceneFile } from './scene-file';

function assertSceneName(name: unknown): asserts name is string {
  if (!isSceneName(name)) throw new Error('invalid scene name');
}

/**
 * Scene file IPC (SC01, decision 0014): the editor window owns the authored scene and reads /
 * writes `<project folder>/scenes/<name>.scene.json` (PJ01: `root` = main/project.ts
 * `projectRoot()`; the e2e fixtures move it with the override variable). Editor role only (role-checked per channel:
 * main/editor-ipc-roles.test.ts). A save validates the scene before the disk is touched and writes
 * the serialized envelope, never the raw payload; saves to one file are serialized.
 */
export function registerSceneIpc(root: () => string): void {
  const queues = new Map<string, Promise<unknown>>();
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
      const path = scenePath(root(), name);
      // a load waits for the saves already queued for that file
      await (queues.get(path) ?? Promise.resolve()).catch(() => {});
      await assertRealInside(root(), path); // RV01: a linked scenes/ may not lead out
      // P401: a v3 file gets a Post Process Volume holding the post values the app had
      return readSceneFile(path, name, lastGoodScene(name), undefined, async () => ({
        postValues: (await lastGood())?.params ?? {},
      }));
    },
    ['editor'],
  );
  guardedHandle(
    ipcMain,
    CHANNELS.sceneSave,
    (_e, name: unknown, scene: unknown) => {
      assertSceneName(name);
      const v = validateScene(scene); // before the disk is touched
      if (!v.ok) throw new Error(`invalid scene: ${v.problem}`);
      const path = scenePath(root(), name);
      const next = (queues.get(path) ?? Promise.resolve())
        .catch(() => {})
        .then(async () => {
          await assertRealInside(root(), path); // RV01: a linked scenes/ may not lead out
          await writeSceneFile(path, v.scene);
        });
      queues.set(path, next);
      void next.then(
        () => queues.get(path) === next && queues.delete(path),
        () => queues.get(path) === next && queues.delete(path),
      );
      return next;
    },
    ['editor'],
  );
}
