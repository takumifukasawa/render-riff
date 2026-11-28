/**
 * EDITOR window: load the authored scene and wire it up (SC01): the store (scene-store.ts), the
 * autosave to `scenes/<name>.scene.json` through main (scene-autosave.ts; flushed on pagehide)
 * and the patches to the output window (scene-sync.ts, on every link). One per editor page.
 */
import { DEFAULT_SCENE_NAME } from '@render-riff/scene';
import type { SceneApi, SceneLoadResult } from '../../../shared/preload-api';
import type { EngineClient } from '../host/transport';
import { createSceneAutosave, flushSceneAutosave, type SceneAutosave } from './scene-autosave';
import { createEditorScene, type EditorScene } from './scene-store';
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
 * the file is good again. The renderer's own empty fallback (no API, or the load failed) is not:
 * saving it would overwrite a file that may be fine.
 */
export function resavesOnBoot(loaded: SceneLoadResult): boolean {
  return !!loaded.problem && (loaded.origin === 'last-good' || loaded.origin === 'default');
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
  name?: string;
}): Promise<EditorSceneRuntime | null> {
  if (booting) return booting;
  booting = (async () => {
    const name = deps.name ?? DEFAULT_SCENE_NAME;
    let loaded: SceneLoadResult;
    try {
      loaded = deps.api
        ? await deps.api.load(name)
        : { name, scene: { version: 1, entities: [] }, origin: 'empty' };
    } catch (e) {
      console.warn('[scene] could not load the scene; starting empty (not saved)', e);
      loaded = { name, scene: { version: 1, entities: [] }, origin: 'empty', problem: String(e) };
    }
    if (loaded.problem)
      console.warn(`[scene] ${name}: ${loaded.problem}; started from ${loaded.origin}`);
    const store = createEditorScene(loaded.name, loaded.scene);
    const api = deps.api;
    const autosave = api ? createSceneAutosave(store, { save: (n, s) => api.save(n, s) }) : null;
    if (autosave && resavesOnBoot(loaded)) {
      autosave.pending = true;
      void flushSceneAutosave(autosave);
    }
    const sync = createSceneSync(store, { send: (cmd) => deps.client.send(cmd) });
    deps.client.on('sceneDoc.resync', () => onResyncSceneSync(sync));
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
