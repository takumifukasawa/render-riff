/**
 * EDITOR window: the scene commands (PB03, decision 0016 Q122). `scene.open <scenes/x.scene.json>`
 * ("Open Scene...", the palette lists the project's `*.scene.json`) and `scene.new <name>`
 * ("New Scene...", free text) run the flow of scene-open.ts with the page's real Play controller,
 * autosave and scene store. `openScene(relPath)` is the entry point the Project panel's
 * double-click uses (PB04): same flow, the result says ok / why not.
 */
import { enumArgSchema } from '../commands/args-schema';
import { registerCommands, type CommandRegistry } from '../commands/registry';
import { appendConsoleLog, getConsoleLog } from '../console/console-log';
import { getPlayController } from '../play/play-boot';
import { runPlayController } from '../play/play-controller';
import { isPlaying } from '../play/play-mode';
import { getAppSelection, setSelection } from '../selection/selection';
import { openPalette, subscribePalette, getPaletteState } from '../palette/palette-host';
import { SCENE_MENU_COMMANDS } from '../../../shared/project-switch';
import {
  flushEditorScene,
  getEditorScene,
  onEditorSceneReady,
  openLoadedEditorScene,
} from './scene-boot';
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
import { subscribeEditorSceneView } from './use-editor-scene';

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

/**
 * Registers `scene.open` / `scene.new` (window level, AI02: editor-main.tsx) and keeps their scene
 * list current: read again when the open scene changes, after a scene flow, on a sketch-folder
 * change and whenever the palette opens. Returns stop.
 */
export function startSceneFileCommands(reg: CommandRegistry): () => void {
  let names: readonly string[] = [];
  let offCommands = registerSceneFileCommands(reg, names);
  let live = true;
  let readSeq = 0;
  const refresh = () => {
    const seq = ++readSeq;
    void window.api?.scene?.list().then(
      (l) => {
        if (!live || seq !== readSeq || l.join('\n') === names.join('\n')) return;
        names = l;
        offCommands();
        offCommands = registerSceneFileCommands(reg, names); // re-registered with the new list
      },
      () => {},
    );
  };
  sceneListeners.add(refresh);
  const offExternal = window.api?.sketch?.onExternalChange(refresh);
  // F5: the list is read again whenever the palette opens (a rename / delete in the Project
  // panel or in Finder / Explorer has no watcher event)
  let wasOpen = getPaletteState().open;
  const offPalette = subscribePalette(() => {
    const isOpen = getPaletteState().open;
    if (isOpen && !wasOpen) refresh();
    wasOpen = isOpen;
  });
  let openName = getEditorScene()?.store.name ?? null;
  const offScene = subscribeEditorSceneView(
    () => getEditorScene()?.store ?? null,
    onEditorSceneReady,
    () => {
      const n = getEditorScene()?.store.name ?? null;
      if (n === openName) return;
      openName = n;
      refresh();
    },
  );
  refresh();
  return () => {
    live = false;
    sceneListeners.delete(refresh);
    offExternal?.();
    offPalette();
    offScene();
    offCommands();
  };
}

function registerSceneFileCommands(reg: CommandRegistry, names: readonly string[]): () => void {
  const paths = names.map(scenePathOfName);
  return registerCommands(reg, [
    {
      id: SCENE_COMMANDS.open,
      title: 'Open Scene...',
      run: (args) => {
        const p = argText(args);
        if (p) return openScene(p);
        if (args === undefined) askInPalette(SCENE_COMMANDS.open);
        return null;
      },
      // F5: a name off the (re-read) list may still be typed: the flow says why it cannot open
      enabled: (args) =>
        args === undefined ? paths.length > 0 : paths.includes(argText(args) ?? ''),
      disabledReason: 'No such scene in the project',
      effects: ['dialog'],
      // without args (the File menu: execCommand) it opens the palette on itself; the palette and
      // the API pass the path
      args: { schema: enumArgSchema(paths) },
    },
    {
      id: SCENE_COMMANDS.new,
      title: 'New Scene...',
      run: (args) => {
        const n = argText(args);
        if (n !== null) return newScene(n, names);
        if (args === undefined) askInPalette(SCENE_COMMANDS.new);
        return null;
      },
      enabled: (args) =>
        args === undefined || newSceneNameProblem(argText(args) ?? '', names) === null,
      disabledReason: 'Type a new scene name (letters, digits, - and _)',
      effects: ['dialog'],
      args: {
        schema: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$' },
        check: (a) => newSceneNameProblem(argText(a) ?? '', names),
      },
    },
  ]);
}
