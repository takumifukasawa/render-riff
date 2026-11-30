/**
 * EDITOR window: the scene commands (PB03, decision 0016 Q122). `scene.open <scenes/x.scene.json>`
 * ("Open Scene...", the palette lists the project's `*.scene.json`) and `scene.new <name>`
 * ("New Scene...", free text) run the flow of scene-open.ts with the page's real Play controller,
 * autosave and scene store. `openScene(relPath)` is the entry point the Project panel's
 * double-click uses (PB04): same flow, the result says ok / why not.
 */
import { useEffect, useState } from 'react';
import { registerCommand } from '../commands/registry';
import { getWindowCommands } from '../commands/window-commands';
import { appendConsoleLog, getConsoleLog } from '../console/console-log';
import { getPlayController } from '../play/play-boot';
import { runPlayController } from '../play/play-controller';
import { isPlaying } from '../play/play-mode';
import { getAppSelection, setSelection } from '../selection/selection';
import { openPalette, subscribePalette, getPaletteState } from '../palette/palette-host';
import { SCENE_MENU_COMMANDS } from '../../../shared/project-switch';
import { flushEditorScene, getEditorScene, openLoadedEditorScene } from './scene-boot';
import { askScene, clearSceneError, getSceneNotices, showSceneError } from './scene-notice';
import {
  createSceneFlowGuard,
  newSceneNameProblem,
  runNewScene,
  runSceneOpen,
  sceneFlowTarget,
  scenePathOfName,
  subscribeSceneFlow,
  type SceneOpenDeps,
  type SceneOpenResult,
} from './scene-open';
import { BUSY_REASON } from './scene-refusals';
import { editorSceneBusy } from './scene-store';
import { useEditorScene } from './use-editor-scene';

/** PF02 F8: the File menu runs these too (shared with main). */
export const SCENE_COMMANDS = SCENE_MENU_COMMANDS;

const pageGuard = createSceneFlowGuard();

/**
 * PF02 C6: the scene this page is opening now (null: none). The Project panel can mark the item /
 * ignore repeats with it; `subscribeSceneOpenInFlight` hears every start and end.
 */
export const sceneOpenInFlight = (): string | null => sceneFlowTarget(pageGuard);
export const subscribeSceneOpenInFlight = (cb: () => void): (() => void) =>
  subscribeSceneFlow(pageGuard, cb);

/** The page's real Play controller, scene autosave and store behind the open flow. */
export function pageSceneOpenDeps(): SceneOpenDeps {
  const api = () => {
    const a = window.api?.scene;
    if (!a) throw new Error('scene files are not available in this window');
    return a;
  };
  return {
    current: () => getEditorScene()?.store.name ?? null,
    busy: () => {
      const s = getEditorScene()?.store;
      return s && editorSceneBusy(s) ? BUSY_REASON : null;
    },
    playing: () => isPlaying(getPlayController().state),
    // C4: the snapshot of the other scene restarts the output (once)
    stop: () => void runPlayController(getPlayController(), 'stop', { restartOutput: false }),
    flushScene: flushEditorScene,
    confirm: askScene, // F3: in the editor, never window.confirm
    list: () => api().list(),
    load: (name) => api().load(name),
    apply: (loaded) => {
      setSelection(getAppSelection(), []); // the old scene's entities are gone
      if (!openLoadedEditorScene(loaded)) throw new Error('the scene is not loaded yet');
    },
    remember: (name) => api().remember(name),
    create: (name) => api().create(name),
    guard: pageGuard,
  };
}

const sceneListeners = new Set<() => void>();

function report(r: SceneOpenResult, what: string): SceneOpenResult {
  if (r.quiet) return r; // C6: a repeat of the open in flight
  if (r.ok) {
    for (const cb of [...sceneListeners]) cb();
    appendConsoleLog(getConsoleLog(), {
      level: 'info',
      source: 'file',
      message: `Opened scene ${scenePathOfName(r.name)}`,
    });
  } else {
    const message = `${what} failed: ${r.reason}`;
    appendConsoleLog(getConsoleLog(), { level: 'error', source: 'file', message });
    showSceneError(message); // F3: said in the editor, not only in the Console
  }
  return r;
}

/** A new attempt clears the notice of the last one (not while a flow runs: its question stays). */
function startAttempt(): void {
  if (!pageGuard.running) clearSceneError(getSceneNotices());
}

/**
 * PB04: open `scenes/<name>.scene.json` (project-relative) of the current project. Resolves to
 * `{ok: true, name}` (also when it is already open) or `{ok: false, reason}` (also a Console line).
 */
export async function openScene(relPath: string): Promise<SceneOpenResult> {
  const before = getEditorScene()?.store.name ?? null;
  startAttempt();
  const r = await runSceneOpen(pageSceneOpenDeps(), relPath);
  if (r.ok && r.name === before) return r; // already open: nothing to say
  return report(r, 'Open scene');
}

/** New Scene: create `scenes/<name>.scene.json` from the default scene and open it. */
export async function newScene(
  name: string,
  existing: readonly string[],
): Promise<SceneOpenResult> {
  startAttempt();
  return report(await runNewScene(pageSceneOpenDeps(), name, existing), 'New scene');
}

const argText = (args: unknown): string | null => (typeof args === 'string' ? args : null);

/**
 * F8: a command run without its argument (the File menu) opens the palette on it, so the user
 * picks the scene / types the name there.
 */
const askInPalette = (id: string) => openPalette({ query: `${id} ` });

/** Registers `scene.open` / `scene.new` and keeps their scene list current. */
export function useSceneFileCommands(): void {
  const [names, setNames] = useState<readonly string[]>([]);
  const open = useEditorScene()?.store.name ?? null;
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const bump = () => setTick((t) => t + 1);
    sceneListeners.add(bump);
    const off = window.api?.sketch?.onExternalChange(bump);
    // F5: the list is read again whenever the palette opens (a rename / delete in the Project
    // panel or in Finder / Explorer has no watcher event)
    let wasOpen = getPaletteState().open;
    const offPalette = subscribePalette(() => {
      const isOpen = getPaletteState().open;
      if (isOpen && !wasOpen) bump();
      wasOpen = isOpen;
    });
    return () => {
      sceneListeners.delete(bump);
      off?.();
      offPalette();
    };
  }, []);
  useEffect(() => {
    let live = true;
    void window.api?.scene?.list().then(
      (l) => live && setNames(l),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [open, tick]);
  const key = names.join('\n');
  useEffect(() => {
    const paths = names.map(scenePathOfName);
    const offOpen = registerCommand(getWindowCommands(), {
      id: SCENE_COMMANDS.open,
      title: 'Open Scene...',
      run: (args) => {
        const p = argText(args);
        if (p) void openScene(p);
        else if (args === undefined) askInPalette(SCENE_COMMANDS.open);
      },
      // F5: a name off the (re-read) list may still be typed: the flow says why it cannot open
      enabled: (args) =>
        args === undefined ? paths.length > 0 : paths.includes(argText(args) ?? ''),
      arg: { values: paths, toArgs: (v) => v, required: true },
    });
    const offNew = registerCommand(getWindowCommands(), {
      id: SCENE_COMMANDS.new,
      title: 'New Scene...',
      run: (args) => {
        const n = argText(args);
        if (n !== null) void newScene(n, names);
        else if (args === undefined) askInPalette(SCENE_COMMANDS.new);
      },
      enabled: (args) =>
        args === undefined || newSceneNameProblem(argText(args) ?? '', names) === null,
      arg: {
        values: [],
        toArgs: (v) => v,
        required: true,
        free: (t) => newSceneNameProblem(t, names),
      },
    });
    return () => {
      offOpen();
      offNew();
    };
    // re-registered when the scene list changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}
