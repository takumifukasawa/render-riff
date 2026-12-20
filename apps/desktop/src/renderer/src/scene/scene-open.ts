/**
 * EDITOR window: opening another scene of the project without a relaunch (PB03, decision 0016
 * Q122 / "Implemented (PB03)"; PF02 "Review fixes PF02"). The order: refuse while a drag / Pilot
 * transaction is open (R412), refuse a file that vanished, flush the scene autosave (a FAILED
 * write asks in the editor; no = nothing changes), load the other scene document, then in one
 * task end Play without an output restart and apply: the old autosave saves what was edited
 * meanwhile, the editor store resets (undo history and runtime layer cleared) and the scene sync
 * sends the output its snapshot over the existing link; the output restarts once from the new
 * scene's authored values (host/engine-service.ts). Finally main remembers the open scene for
 * this project (userData). One flow at a time; a repeat of the open in flight joins it quietly.
 * Plain data + functions; the page's real deps are wired in scene-commands.ts.
 */
import { SCENES_DIR, SCENE_FILE_SUFFIX, isSceneName } from '@render-riff/scene';
import type { SceneLoadResult } from '../../../shared/preload-api';
import { ipcErrorText } from '../projects/switch-flow';

/**
 * `quiet` (PF02 C6): a repeat of an open that is already running (same target: its result; another
 * target: refused). Nothing to tell the user: no Console line, no notice.
 */
export type SceneOpenResult =
  { ok: true; name: string; quiet?: true } | { ok: false; reason: string; quiet?: true };

/**
 * One scene flow (open / new) at a time per page. PF02 C6: `target` is the scene being opened
 * (null when none), `flow` its result; `listeners` hear every start / end (the Project panel can
 * show the open in flight: `subscribeSceneFlow`).
 */
export type SceneFlowGuard = {
  running: boolean;
  target: string | null;
  flow: Promise<SceneOpenResult> | null;
  listeners: Set<() => void>;
};

export function createSceneFlowGuard(): SceneFlowGuard {
  return { running: false, target: null, flow: null, listeners: new Set() };
}

/** The scene being opened now (null: no flow runs). */
export const sceneFlowTarget = (g: SceneFlowGuard): string | null => (g.running ? g.target : null);

export function subscribeSceneFlow(g: SceneFlowGuard, cb: () => void): () => void {
  g.listeners.add(cb);
  return () => void g.listeners.delete(cb);
}

export type SceneOpenDeps = {
  /** The open scene's name (null before the page's scene loaded). */
  current(): string | null;
  /** R412 (PF02 C3): why the scene cannot be switched now (a drag / Pilot is open), else null. */
  busy(): string | null;
  playing(): boolean;
  /**
   * End Play WITHOUT restarting the output (PF02 C4): the snapshot of the other scene, sent right
   * after in the same task, restarts it once.
   */
  stop(): void;
  /** Save the pending scene edits now; true when the write succeeded (or nothing was pending). */
  flushScene(): Promise<boolean>;
  /** PF02 F3: an in-editor question (the scene notice strip), never a native dialog. */
  confirm(message: string, ok: string): Promise<boolean>;
  /** PF02 F5: the project's scene names now (a vanished file is refused, not re-created). */
  list(): Promise<readonly string[]>;
  load(name: string): Promise<SceneLoadResult>;
  /** Put the loaded scene into the editor store (and so the output). May throw (the reason). */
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

/** PF02 C5: the page's scene has not booted yet. */
export const SCENE_LOADING_REASON = 'the scene is still loading; try again in a moment';
export const SCENE_OPENING_REASON = 'another scene is being opened';

/**
 * PF02 order: refuse while a drag is open (C3) -> the file still exists (F5) -> flush the old
 * scene (a FAILED write asks in the editor; an edit made during the flush is not a failure, C2)
 * -> load -> end Play without a restart (C4: Play runs on until the other scene is ready) ->
 * apply (which flushes once more what was edited while the load ran, C1) -> remember.
 */
async function openNamed(
  d: SceneOpenDeps,
  name: string,
  created: boolean,
): Promise<SceneOpenResult> {
  const busy = d.busy();
  if (busy) return { ok: false, reason: busy };
  if (!created) {
    const names = await d.list().catch(() => null);
    if (names && !names.includes(name))
      return {
        ok: false,
        reason: `${scenePathOfName(name)} no longer exists (renamed or deleted?)`,
      };
  }
  const saved = await d.flushScene().catch(() => false);
  if (!saved) {
    const ok = await d.confirm(
      `The scene could not be saved. Open ${name} anyway and lose the unsaved scene edits?`,
      `Open ${name}`,
    );
    if (!ok) return { ok: false, reason: 'cancelled: the open scene could not be saved' };
  }
  let loaded: SceneLoadResult;
  try {
    loaded = await d.load(name);
  } catch (e) {
    return { ok: false, reason: errorText(e) };
  }
  if (d.playing()) d.stop();
  try {
    d.apply(loaded);
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
  await d.remember(loaded.name).catch((e: unknown) => {
    console.warn('[scene] could not remember the open scene', e);
  });
  return { ok: true, name: loaded.name };
}

const notifyFlow = (g: SceneFlowGuard) => {
  for (const cb of [...g.listeners]) cb();
};

function guarded(
  d: SceneOpenDeps,
  target: string,
  run: () => Promise<SceneOpenResult>,
): Promise<SceneOpenResult> {
  const g = d.guard;
  if (g.running) {
    // C6: a repeat (Enter after a double-click, ...) of the open in flight joins it quietly
    if (g.target === target && g.flow) return g.flow.then((r) => ({ ...r, quiet: true }));
    return Promise.resolve({ ok: false, reason: SCENE_OPENING_REASON, quiet: true });
  }
  if (d.current() === null) return Promise.resolve({ ok: false, reason: SCENE_LOADING_REASON });
  g.running = true;
  g.target = target;
  const flow = (async () => {
    try {
      return await run();
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : String(e) } as SceneOpenResult;
    } finally {
      g.running = false;
      g.target = null;
      g.flow = null;
      notifyFlow(g);
    }
  })();
  g.flow = flow;
  notifyFlow(g);
  return flow;
}

/** Open `scenes/<name>.scene.json` (project-relative). The open scene again is a no-op. */
export function runSceneOpen(d: SceneOpenDeps, relPath: string): Promise<SceneOpenResult> {
  const name = sceneNameOfPath(relPath);
  if (name === null)
    return Promise.resolve({
      ok: false,
      reason: `not a scene file (${SCENES_DIR}/<name>${SCENE_FILE_SUFFIX}): ${relPath}`,
    });
  if (name === d.current() && !d.guard.running) return Promise.resolve({ ok: true, name });
  return guarded(d, name, () => openNamed(d, name, false));
}

/** New Scene: create `scenes/<name>.scene.json` from the default scene, then open it. */
export function runNewScene(
  d: SceneOpenDeps,
  name: string,
  existing: readonly string[],
): Promise<SceneOpenResult> {
  const problem = newSceneNameProblem(name, existing);
  if (problem) return Promise.resolve({ ok: false, reason: problem });
  return guarded(d, name, async () => {
    const busy = d.busy();
    if (busy) return { ok: false, reason: busy };
    try {
      await d.create(name);
    } catch (e) {
      return { ok: false, reason: errorText(e) };
    }
    return openNamed(d, name, true);
  });
}
