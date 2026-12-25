/**
 * EDITOR window: load the authored scene and wire it up (SC01): the store (scene-store.ts), the
 * autosave to `scenes/<name>.scene.json` through main (scene-autosave.ts; flushed on pagehide)
 * and the patches to the output window (scene-sync.ts, on every link). One per editor page.
 */
import { DEFAULT_SCENE_NAME, emptyScene, sceneFileName } from '@render-riff/scene';
import type { SceneApi, SceneLoadResult } from '../../../shared/preload-api';
import { appendConsoleLog, getConsoleLog, type ConsoleEntry } from '../console/console-log';
import type { EngineClient } from '../host/transport';
import { ipcErrorText } from '../projects/switch-flow';
import { newSeqBase } from 'app-mcp-bridge/contract';
import {
  createSceneAutosave,
  disposeSceneAutosave,
  flushSceneAutosave,
  leaveSceneAutosave,
  sceneAutosaveFailed,
  type SceneAutosave,
} from './scene-autosave';
import { bindProjectDataRepair, repairProjectData } from '../scripts/project-data-repair';
import { resolveSceneConflict } from './scene-conflict';
import { getSceneNotices, showSceneError } from './scene-notice';
import {
  cancelEditorScene,
  clearRuntimeEditorScene,
  createEditorScene,
  editorSceneBusy,
  loadEditorScene,
  type EditorScene,
} from './scene-store';
import {
  createSceneSync,
  linkSceneSync,
  onResyncSceneSync,
  unlinkSceneSync,
  type SceneSync,
} from './scene-sync';
import { getTimelineDocs } from '../timeline/docs-boot';
import type { TimelineDocs } from '../timeline/docs';
import { createTimelineSync, type TimelineSync } from './timeline-sync';

export type EditorSceneRuntime = {
  store: EditorScene;
  autosave: SceneAutosave | null;
  sync: SceneSync;
  /** TB3: the timeline documents' mirror on the same port and seq series (null: no documents). */
  timelineSync: TimelineSync | null;
  loaded: SceneLoadResult;
};

let current: EditorSceneRuntime | null = null;
let sceneApi: SceneApi | undefined;
type StopPlay = (opts?: { restartOutput?: boolean }) => void;
let stopPlay: StopPlay = () => {};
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

/** SB03b: reset the misfit script prop values of the page's scene now (no scene yet: nothing). */
export function repairEditorProjectData(): void {
  if (current) repairProjectData(current.store);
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

const log = (level: ConsoleEntry['level'], message: string): void =>
  appendConsoleLog(getConsoleLog(), { level, source: 'file', message });

/** The autosave of a freshly loaded scene (null when this load must not be saved over). */
function autosaveFor(store: EditorScene, loaded: SceneLoadResult): SceneAutosave | null {
  const api = sceneApi;
  const autosave =
    api && autosavesScene(loaded)
      ? createSceneAutosave(store, {
          save: (n, s, mode) => api.save(n, s, mode),
          // SV1: as the timelines do (timeline/docs.ts)
          onError: (e, retryMs) =>
            log(
              'error',
              `Could not save ${sceneFileName(loaded.name)}: ${ipcErrorText(e instanceof Error ? e.message : String(e))}; ${retryMs === null ? 'the next save retries' : `retrying in ${retryMs / 1000} s`}`,
            ),
          onConflict: () => void askAbout(),
          onKept: (path, mode) =>
            log(
              'warn',
              mode === 'leave'
                ? `The scene file changed outside the app and was left as it is; your scene is in ${path}`
                : `The outside version of the scene file is in ${path}`,
            ),
        })
      : null;
  const askAbout = async () => {
    if (api && autosave)
      await resolveSceneConflict(
        { notices: getSceneNotices(), load: (n) => api.load(n), stopPlay: () => stopPlay(), log },
        autosave,
      );
  };
  if (autosave && resavesOnBoot(loaded)) {
    autosave.pending = true;
    void flushSceneAutosave(autosave);
  }
  return autosave;
}

function reportLoad(loaded: SceneLoadResult): void {
  if (loaded.problem)
    console.warn(`[scene] ${loaded.name}: ${loaded.problem}; started from ${loaded.origin}`);
  const entry = sceneLoadEntry(loaded);
  if (!entry) return;
  appendConsoleLog(getConsoleLog(), entry);
  // PF02 F3: a scene that is not its file (substituted, or its edits not saved) is said in the
  // editor, not only in the Console
  showSceneError(entry.message);
}

/**
 * PF02 C2: save the page scene's pending edits now; true when the write succeeded (or nothing was
 * pending, or this page has no autosave). An edit made while the write was in flight is NOT a
 * failure: it is saved by the next flush (the switch flushes again, `openLoadedEditorScene`).
 */
export async function flushEditorScene(): Promise<boolean> {
  const a = current?.autosave;
  if (!a) return true;
  await flushSceneAutosave(a);
  return !sceneAutosaveFailed(a) && !a.conflict;
}

/**
 * SV1: the same before the page lets go of the scene (another scene or project, quit). While the
 * file is one that was changed outside, the scene is kept in a copy next to it (true then).
 */
export async function leaveEditorScene(): Promise<boolean> {
  const a = current?.autosave;
  return a ? leaveSceneAutosave(a) : true;
}

/**
 * DA2: main asked before it quits (the quit is decided): the values marked "Keep after Stop" are
 * written as a Stop writes them, so Play ends first when there are any. Not on `pagehide`: a
 * reloaded page joins the running Play again (RV02).
 */
async function quitEditorScene(): Promise<boolean> {
  if (current && current.store.keeps.length > 0) stopPlay({ restartOutput: false });
  return leaveEditorScene();
}

/**
 * PF02 C1: the old scene's last flush right before the switch (the save IPC leaves synchronously,
 * so an edit made while `scene:load` ran reaches the old file; main serialises per file). A drag
 * opened meanwhile goes dead with the switch: it is cancelled first, never saved half-way (C3).
 * A failure here is said in the editor: the old scene is gone from the page by then.
 */
function retireAutosave(rt: EditorSceneRuntime): void {
  const old = rt.autosave;
  if (editorSceneBusy(rt.store)) cancelEditorScene(rt.store);
  rt.autosave = null; // the reset below must not arm the old one
  if (!old) return;
  const name = old.store.name;
  const last = old.pending || old.conflict ? leaveSceneAutosave(old) : null;
  disposeSceneAutosave(old);
  void last?.then((kept) => {
    if (kept) return;
    const message = `the last edits of scene ${name} could not be saved (see the Console)`;
    appendConsoleLog(getConsoleLog(), { level: 'error', source: 'file', message });
    showSceneError(message);
  });
}

/**
 * PB03: put another loaded scene into the page (scene-open.ts runs the order before this: the
 * old scene flushed, Play stopped). The old autosave saves what was edited since (PF02 C1) and is
 * dropped; the store resets (undo history and runtime layer cleared; the sync sends the output a
 * snapshot of the new name) and the new scene gets its own autosave (none for an unreadable file,
 * like at boot). False before the page's scene loaded.
 */
export function openLoadedEditorScene(loaded: SceneLoadResult): boolean {
  const rt = current;
  if (!rt) return false;
  retireAutosave(rt);
  reportLoad(loaded);
  loadEditorScene(rt.store, loaded.name, loaded.scene);
  rt.autosave = autosaveFor(rt.store, loaded);
  rt.loaded = loaded;
  return true;
}

/** PB03: the scene the page opens on: `deps.name`, else the project's remembered one, else main. */
async function bootSceneName(api: SceneApi | undefined, name: string | undefined): Promise<string> {
  if (name !== undefined) return name;
  if (!api?.openName) return DEFAULT_SCENE_NAME;
  try {
    const open = await api.openName();
    if (open.problem) {
      console.warn(`[scene] ${open.problem}`);
      appendConsoleLog(getConsoleLog(), { level: 'warn', source: 'file', message: open.problem });
    }
    return open.name;
  } catch (e) {
    console.warn('[scene] could not read the open scene; opening main', e);
    return DEFAULT_SCENE_NAME;
  }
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
  /** SV1: end Play (a Reload of the scene file while it runs). */
  stopPlay?: StopPlay;
  /** TB3: the page's timeline documents (default: `getTimelineDocs()` once the scene loaded). */
  timelineDocs?: TimelineDocs | null;
}): Promise<EditorSceneRuntime | null> {
  if (booting) return booting;
  booting = (async () => {
    sceneApi = deps.api;
    stopPlay = deps.stopPlay ?? stopPlay;
    const name = await bootSceneName(deps.api, deps.name);
    let loaded: SceneLoadResult;
    try {
      loaded = deps.api
        ? await deps.api.load(name)
        : { name, scene: emptyScene(), origin: 'empty' };
    } catch (e) {
      console.warn('[scene] could not load the scene; starting empty (not saved)', e);
      loaded = { name, scene: emptyScene(), origin: 'empty', problem: String(e) };
    }
    reportLoad(loaded);
    const store = createEditorScene(loaded.name, loaded.scene);
    const autosave = autosaveFor(store, loaded);
    const sync = createSceneSync(store, { send: (cmd) => deps.client.send(cmd) }, newSeqBase());
    deps.client.on('sceneDoc.resync', (e) => onResyncSceneSync(sync, e.seq));
    // TB3 (decision 0029 §3): the editor is the output's only source of timeline files
    const docs = deps.timelineDocs === undefined ? getTimelineDocs() : deps.timelineDocs;
    const timelineSync = docs ? createTimelineSync(sync, docs) : null;
    // C403: the output restarted (any source: key, palette, header, MIDI): the runtime layer goes
    deps.client.on('scene.restarted', () => clearRuntimeEditorScene(store));
    deps.prepare?.(store);
    // SB03b: a saved prop value that no longer fits its script's schema is reset (here: at a scene
    // load and after Play; `scripts.state` triggers it in editor-boot.ts)
    bindProjectDataRepair(store);
    deps.onLink((up) => (up ? linkSceneSync(sync) : unlinkSceneSync(sync)));
    // PB03: the autosave of whichever scene is open when the page goes away
    // SV1: and when main asks before it quits (the windows are still open then)
    if (deps.api) {
      window.addEventListener('pagehide', () => void leaveEditorScene());
      deps.api.onFlush(quitEditorScene);
    }
    current = { store, autosave, sync, timelineSync, loaded };
    repairProjectData(store);
    for (const cb of [...readyListeners]) cb();
    return current;
  })();
  return booting;
}
