/**
 * EDITOR window: the scene file was changed outside the app (SV1). Main refused the save
 * (main/scene-save.ts); the autosave holds back until the notice strip's question is answered:
 * Reload takes the file as one undo step (Undo brings the editor's version back, and that is then
 * saved), Keep mine writes the editor's scene over the file. Edits stay possible meanwhile.
 * Plain functions; wired in scene-boot.ts.
 */
import type { SceneLoadResult } from '../../../shared/preload-api';
import type { SceneConflict } from '../../../shared/scene-save';
import type { ConsoleEntry } from '../console/console-log';
import {
  flushSceneAutosave,
  overwriteSceneAutosave,
  releaseSceneAutosave,
  settleSceneAutosave,
  type SceneAutosave,
} from './scene-autosave';
import { chooseSceneIn, type SceneNotices } from './scene-notice';
import { sceneReplaceOps } from './scene-replace';
import {
  applyEditorScene,
  cancelEditorScene,
  editorSceneBusy,
  endPlayEditorScene,
  loadEditorScene,
} from './scene-store';

export type SceneConflictDeps = {
  notices: SceneNotices;
  load(name: string): Promise<SceneLoadResult>;
  /** End Play: the file is the authored scene, not Play's copy of it. */
  stopPlay(): void;
  log(level: ConsoleEntry['level'], message: string): void;
};

export const RELOAD_LABEL = 'Reload from disk';

export function sceneConflictMessage(c: SceneConflict): string {
  return c.problem === null
    ? `${c.file} changed outside the app. Reload takes the file (Undo brings your version back); Keep mine writes your scene over it. Nothing is saved until you choose.`
    : `${c.file} changed outside the app and is not a valid scene (${c.problem}). Keep mine writes your scene over it and keeps the file as ${c.file}.bad. Nothing is saved until you choose.`;
}

/** Ask once about `a.conflict` and do what was chosen (the question goes with the autosave). */
export async function resolveSceneConflict(d: SceneConflictDeps, a: SceneAutosave): Promise<void> {
  const c = a.conflict;
  if (!c) return;
  const message = sceneConflictMessage(c);
  d.log('warn', message);
  const mine = { value: 'mine', label: 'Keep mine' } as const;
  const choices =
    c.problem === null
      ? ([{ value: 'reload', label: 'Reload' }, mine] as const)
      : ([mine] as const);
  const question = chooseSceneIn<'reload' | 'mine'>(d.notices, message, choices);
  a.withdraw = question.withdraw;
  const answer = await question.answer;
  a.withdraw = null;
  if (answer === null || a.disposed) return;
  if (answer === 'mine') await overwriteSceneAutosave(a);
  else await reload(d, a, c.file);
}

async function reload(d: SceneConflictDeps, a: SceneAutosave, file: string): Promise<void> {
  const { store } = a;
  let problem: string;
  try {
    const loaded = await d.load(store.name);
    if (a.disposed) return;
    if (loaded.origin === 'file') {
      take(d, a, loaded);
      return;
    }
    problem = loaded.problem ?? 'it is gone';
  } catch (e) {
    if (a.disposed) return;
    problem = e instanceof Error ? e.message : String(e);
  }
  // it changed again since the question: the editor's scene stays and its save goes on
  d.log('error', `${file} could not be reloaded (${problem}); the app keeps your version`);
  releaseSceneAutosave(a);
  await flushSceneAutosave(a);
}

function take(d: SceneConflictDeps, a: SceneAutosave, loaded: SceneLoadResult): void {
  const { store } = a;
  if (editorSceneBusy(store)) cancelEditorScene(store);
  if (store.play) d.stopPlay();
  endPlayEditorScene(store, { bake: false }); // no Play controller: end it here
  try {
    applyEditorScene(store, sceneReplaceOps(store.doc.scene, loaded.scene), 'scene', RELOAD_LABEL);
  } catch (e) {
    console.warn('[scene] the reload could not be one undo step; the history is cleared', e);
    loadEditorScene(store, loaded.name, loaded.scene);
  }
  settleSceneAutosave(a);
  d.log('info', `Reloaded scenes/${loaded.name}.scene.json from disk`);
  if (loaded.migratedFrom === undefined) return;
  a.pending = true; // A401: an older file is saved back as the current version
  void flushSceneAutosave(a);
}
