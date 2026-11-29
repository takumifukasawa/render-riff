/**
 * EDITOR window: load the authored scene and wire it up (SC01): the store (scene-store.ts), the
 * autosave to `scenes/<name>.scene.json` through main (scene-autosave.ts; flushed on pagehide)
 * and the patches to the output window (scene-sync.ts, on every link). One per editor page.
 */
import { DEFAULT_SCENE_NAME, emptyScene } from '@render-riff/scene';
import type { SceneApi, SceneLoadResult } from '../../../shared/preload-api';
import { appendConsoleLog, getConsoleLog, type ConsoleEntry } from '../console/console-log';
import type { EngineClient } from '../host/transport';
import { createSceneAutosave, flushSceneAutosave, type SceneAutosave } from './scene-autosave';
import { clearRuntimeEditorScene, createEditorScene, type EditorScene } from './scene-store';
import {
  createSceneSync,
  linkSceneSync,
  onResyncSceneSync,
  unlinkSceneSync,
  type SceneSync,
} from './scene-sync';

export type EditorSceneRuntime = {
  store: EditorScene;
  autosave: SceneAutosave | null;
  sync: SceneSync;
  loaded: SceneLoadResult;
};

let current: EditorSceneRuntime | null = null;
let booting: Promise<EditorSceneRuntime | null> | null = null;
const readyListeners = new Set<() => void>();

/**
 * A scene main substituted for a bad file (last-good's, else the default, SC05) is saved once, so
 * the file is good again; A401: so is a file of an older version that was migrated on load
 * (`migratedFrom`), so the file on disk becomes the current version at once. The renderer's own
 * empty fallback (no API, or the load failed) is not: saving it would overwrite a file that may
 * be fine.
 */
export function resavesOnBoot(loaded: SceneLoadResult): boolean {
  if (loaded.origin === 'file' && loaded.migratedFrom !== undefined) return true;
  return !!loaded.problem && (loaded.origin === 'last-good' || loaded.origin === 'default');
}

/**
 * R411 (review 4b A2): whether this page autosaves the scene at all. Not when main could not read
 * the file (or keep a copy of a bad one: `unreadable`), nor when the load itself failed here
 * (`empty`): the file may be fine, and the first edit would replace it.
 */
export function autosavesScene(loaded: SceneLoadResult): boolean {
  return loaded.origin !== 'unreadable' && loaded.origin !== 'empty';
}

/** The Console line for a scene that was not loaded from its file (null when it was). */
export function sceneLoadEntry(loaded: SceneLoadResult): ConsoleEntry | null {
  if (!loaded.problem) return null;
  const saved = autosavesScene(loaded)
    ? 'it replaces the file on the next save'
    : 'edits are NOT saved until the file can be read (fix it, then reload the window)';
  return {
    level: autosavesScene(loaded) ? 'warn' : 'error',
    source: 'file',
    message: `scene ${loaded.name}: ${loaded.problem}; showing the ${loaded.origin} scene, ${saved}`,
  };
}

/** The page's scene (null until loaded). */
export function getEditorScene(): EditorSceneRuntime | null {
  return current;
}

/** Calls `cb` once the page's scene is loaded (SC03: `useEditorScene`). Returns the unsubscribe. */
export function onEditorSceneReady(cb: () => void): () => void {
  readyListeners.add(cb);
  return () => void readyListeners.delete(cb);
}

export function bootEditorScene(deps: {
  api: SceneApi | undefined;
  client: EngineClient;
  /** Calls back with true on every new link to the output, false when it goes down. */
  onLink: (cb: (up: boolean) => void) => void;
  /**
   * RV02: runs on the new store before its first link (the Play controller joins a running Play
   * first, so the first snapshot already carries the adopted override).
   */
  prepare?: (store: EditorScene) => void;
  name?: string;
}): Promise<EditorSceneRuntime | null> {
  if (booting) return booting;
  booting = (async () => {
    const name = deps.name ?? DEFAULT_SCENE_NAME;
    let loaded: SceneLoadResult;
    try {
      loaded = deps.api
        ? await deps.api.load(name)
        : { name, scene: emptyScene(), origin: 'empty' };
    } catch (e) {
      console.warn('[scene] could not load the scene; starting empty (not saved)', e);
      loaded = { name, scene: emptyScene(), origin: 'empty', problem: String(e) };
    }
    if (loaded.problem)
      console.warn(`[scene] ${name}: ${loaded.problem}; started from ${loaded.origin}`);
    const entry = sceneLoadEntry(loaded);
    if (entry) appendConsoleLog(getConsoleLog(), entry);
    const store = createEditorScene(loaded.name, loaded.scene);
    const api = deps.api;
    const autosave =
      api && autosavesScene(loaded)
        ? createSceneAutosave(store, { save: (n, s) => api.save(n, s) })
        : null;
    if (autosave && resavesOnBoot(loaded)) {
      autosave.pending = true;
      void flushSceneAutosave(autosave);
    }
    const sync = createSceneSync(store, { send: (cmd) => deps.client.send(cmd) });
    deps.client.on('sceneDoc.resync', (e) => onResyncSceneSync(sync, e.seq));
    // C403: the output restarted (any source: key, palette, header, MIDI): the runtime layer goes
    deps.client.on('scene.restarted', () => clearRuntimeEditorScene(store));
    deps.prepare?.(store);
    deps.onLink((up) => (up ? linkSceneSync(sync) : unlinkSceneSync(sync)));
    if (autosave)
      window.addEventListener('pagehide', () => {
        void flushSceneAutosave(autosave);
      });
    current = { store, autosave, sync, loaded };
    for (const cb of [...readyListeners]) cb();
    return current;
  })();
  return booting;
}
