/**
 * EDITOR window: opening another scene of the project without a relaunch (PB03, decision 0016
 * Q122 / "Implemented (PB03)"). The order mirrors a project switch (projects/switch-flow.ts):
 * stop Play (P404: Play-time edits are a throw-away override), flush the scene autosave (a failed
 * write asks; no = nothing changes), then load the other scene document: the editor store resets
 * (undo history and runtime layer cleared) and the scene sync sends the output its snapshot over
 * the existing link; the output restarts from the new scene's authored values
 * (host/engine-service.ts). Finally main remembers the open scene for this project (userData).
 * Plain data + functions; the page's real deps are wired in scene-commands.ts.
 */
import { SCENES_DIR, SCENE_FILE_SUFFIX, isSceneName } from '@render-riff/scene';
import type { SceneLoadResult } from '../../../shared/preload-api';
import { ipcErrorText } from '../projects/switch-flow';

export type SceneOpenResult = { ok: true; name: string } | { ok: false; reason: string };

/** One scene flow (open / new) at a time per page. */
export type SceneFlowGuard = { running: boolean };

export function createSceneFlowGuard(): SceneFlowGuard {
  return { running: false };
}

export type SceneOpenDeps = {
  /** The open scene's name (null before the page's scene loaded). */
  current(): string | null;
  playing(): boolean;
  stop(): void;
  /** Save the pending scene edits now; true when nothing is left unsaved. */
  flushScene(): Promise<boolean>;
  confirm(message: string): boolean;
  load(name: string): Promise<SceneLoadResult>;
  /** Put the loaded scene into the editor store (and so the output). */
  apply(loaded: SceneLoadResult): void;
  /** Main records the open scene of this project. */
  remember(name: string): Promise<void>;
  /** Main creates `scenes/<name>.scene.json` from the default scene (refuses an existing one). */
  create(name: string): Promise<void>;
  guard: SceneFlowGuard;
};

/** `scenes/<name>.scene.json` (project-relative, `/` or `\`) -> the scene name; else null. */
export function sceneNameOfPath(relPath: string): string | null {
  const parts = relPath.split(/[\\/]/);
  if (parts.length !== 2 || parts[0] !== SCENES_DIR) return null;
  const file = parts[1]!;
  if (!file.endsWith(SCENE_FILE_SUFFIX)) return null;
  const name = file.slice(0, -SCENE_FILE_SUFFIX.length);
  return isSceneName(name) ? name : null;
}

export function scenePathOfName(name: string): string {
  return `${SCENES_DIR}/${name}${SCENE_FILE_SUFFIX}`;
}

/** Why `name` cannot be a new scene (null = it can). */
export function newSceneNameProblem(name: string, existing: readonly string[]): string | null {
  if (name === '') return 'type a scene name';
  if (!isSceneName(name)) return 'use letters, digits, - and _ only (at most 64)';
  if (existing.includes(name)) return `a scene named ${name} already exists`;
  return null;
}

const errorText = (e: unknown) => ipcErrorText(e instanceof Error ? e.message : String(e));

async function openNamed(d: SceneOpenDeps, name: string): Promise<SceneOpenResult> {
  if (d.playing()) d.stop();
  const saved = await d.flushScene().catch(() => false);
  if (!saved) {
    const ok = d.confirm(
      `The scene could not be saved. Open ${name} anyway and lose the unsaved scene edits?`,
    );
    if (!ok) return { ok: false, reason: 'cancelled: the open scene could not be saved' };
  }
  let loaded: SceneLoadResult;
  try {
    loaded = await d.load(name);
  } catch (e) {
    return { ok: false, reason: errorText(e) };
  }
  d.apply(loaded);
  await d.remember(loaded.name).catch((e: unknown) => {
    console.warn('[scene] could not remember the open scene', e);
  });
  return { ok: true, name: loaded.name };
}

async function guarded(
  d: SceneOpenDeps,
  run: () => Promise<SceneOpenResult>,
): Promise<SceneOpenResult> {
  if (d.guard.running) return { ok: false, reason: 'another scene is being opened' };
  d.guard.running = true;
  try {
    return await run();
  } finally {
    d.guard.running = false;
  }
}

/** Open `scenes/<name>.scene.json` (project-relative). The open scene again is a no-op. */
export function runSceneOpen(d: SceneOpenDeps, relPath: string): Promise<SceneOpenResult> {
  const name = sceneNameOfPath(relPath);
  if (name === null)
    return Promise.resolve({
      ok: false,
      reason: `not a scene file (${SCENES_DIR}/<name>${SCENE_FILE_SUFFIX}): ${relPath}`,
    });
  if (name === d.current()) return Promise.resolve({ ok: true, name });
  return guarded(d, () => openNamed(d, name));
}

/** New Scene: create `scenes/<name>.scene.json` from the default scene, then open it. */
export function runNewScene(
  d: SceneOpenDeps,
  name: string,
  existing: readonly string[],
): Promise<SceneOpenResult> {
  const problem = newSceneNameProblem(name, existing);
  if (problem) return Promise.resolve({ ok: false, reason: problem });
  return guarded(d, async () => {
    try {
      await d.create(name);
    } catch (e) {
      return { ok: false, reason: errorText(e) };
    }
    return openNamed(d, name);
  });
}
