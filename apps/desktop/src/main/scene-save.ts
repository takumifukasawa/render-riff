/**
 * The saves of the scene files (`scene:save`): one after the other per file, and never inside a
 * Rename / Delete of the Project panel (RQ1, write-gate.ts). Plain data + functions.
 */
import { sceneFileName, type Scene } from '@render-riff/scene';
import { assertRealInside, projectPath } from './project-root';
import { sceneAfterRename } from './rename-queued';
import { writeSceneFile } from './scene-file';
import { runWrite, type WriteGate } from './write-gate';

export type SceneSaves = {
  readonly root: () => string;
  readonly gate: WriteGate;
  /** Absolute path -> its last save. */
  readonly queues: Map<string, Promise<void>>;
};

export const createSceneSaves = (root: () => string, gate: WriteGate): SceneSaves => ({
  root,
  gate,
  queues: new Map(),
});

/** Save a validated scene. One that waited for a rename is saved with the new names. */
export function saveScene(self: SceneSaves, name: string, scene: Scene): Promise<void> {
  const file = sceneFileName(name);
  return runWrite(self.gate, file, (target) => {
    const next = target.renamed ? sceneAfterRename(file, scene, target.renamed) : scene;
    const root = self.root();
    const path = projectPath(root, ...target.path.split('/'));
    const run = sceneSaved(self, path).then(async () => {
      await assertRealInside(root, path); // RV01: a linked scenes/ may not lead out
      await writeSceneFile(path, next);
    });
    self.queues.set(path, run);
    const end = () => void (self.queues.get(path) === run && self.queues.delete(path));
    run.then(end, end);
    return run;
  });
}

/** Resolves once the saves queued for the scene file at `path` ended (well or not). */
export const sceneSaved = (self: SceneSaves, path: string): Promise<void> =>
  (self.queues.get(path) ?? Promise.resolve()).catch(() => undefined);
