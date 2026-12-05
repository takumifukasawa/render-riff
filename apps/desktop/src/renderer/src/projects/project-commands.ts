/**
 * EDITOR window: the project commands (PJ02, decision 0016; decision 0013 addendum "File menu").
 * `project.new` / `project.open` / `project.openRecent <folder>` are registered in the window's
 * command registry (the palette lists them; Mod+Shift+N / Mod+O in commands/keymap.ts), and the
 * File menu in main runs the same commands through `menu.onProject`. Every one ends in a project
 * switch, which relaunches the app, so each stops Play and flushes the scene first
 * (projects/switch-flow.ts). Effects (AI02): `relaunch` (+ `dialog` for new / open).
 */
import { PROJECT_COMMANDS, type RecentProject } from '../../../shared/project-switch';
import { enumArgSchema } from '../commands/args-schema';
import {
  execCommand,
  registerCommands,
  type CommandEffect,
  type CommandRegistry,
} from '../commands/registry';
import { getSourceStore, startSourceStore } from '../capture/source-store';
import { appendConsoleLog, getConsoleLog } from '../console/console-log';
import { getPlayController } from '../play/play-boot';
import { runPlayController } from '../play/play-controller';
import { isPlaying } from '../play/play-mode';
import { pageFlowErrors, setFlowError } from './flow-error';
import { flushEditorScene } from '../scene/scene-boot';
import { askScene } from '../scene/scene-notice';
import { pageProjectDialogs, projectFlowUi } from './project-dialogs';
import {
  createProjectFlowGuard,
  prepareProjectSwitch,
  runProjectFlow,
  type ProjectFlow,
  type SwitchPrepDeps,
} from './switch-flow';

/** The page's real Play controller, scene autosave and shader sessions behind the prep deps. */
export function pageSwitchDeps(unsavedCode: () => readonly string[]): SwitchPrepDeps {
  return {
    playing: () => isPlaying(getPlayController().state),
    stop: () => void runPlayController(getPlayController(), 'stop'),
    // PF04: the autosave records a failed write (an edit made meanwhile is no failure)
    flushScene: flushEditorScene,
    unsavedCode,
    // RV01: the window's capture status (useProjectCommands keeps the store subscribed)
    recording: () => getSourceStore().snapshot.status?.recording?.active === true,
    stopRecording: async () => {
      await window.api?.capture?.stopRecording();
    },
    // PF04: asked in the editor's notice strip, never a native dialog (background mode)
    ask: askScene,
  };
}

/** RV01: one project flow at a time in this page (File menu, palette, key, picker). */
const flowGuard = createProjectFlowGuard();

/**
 * Run one project action of this page (File menu, palette, key, the first-start picker).
 * Resolves to the error message of a failed switch (also a Console line), else null.
 */
export function runPageProjectFlow(
  flow: ProjectFlow,
  unsavedCode: () => readonly string[],
): Promise<string | null> {
  const api = window.api?.project;
  if (!api) return Promise.resolve(null);
  if (!flowGuard.running) setFlowError(pageFlowErrors, null); // a new attempt clears the line
  return runProjectFlow(
    {
      api,
      ui: projectFlowUi(pageProjectDialogs),
      guard: flowGuard,
      prepare: () => prepareProjectSwitch(pageSwitchDeps(unsavedCode)),
      onError: (message) => {
        // RV01: the picker shows it inline; the Console keeps the line too
        setFlowError(pageFlowErrors, message);
        appendConsoleLog(getConsoleLog(), {
          level: 'error',
          source: 'file',
          message: `Project switch failed: ${message}`,
        });
      },
    },
    flow,
  );
}

const pathArg = (args: unknown): string | null =>
  typeof args === 'string' && args !== '' ? args : null;

/** Every project command relaunches the app; new / open first ask for a folder (native dialog). */
const SWITCH_EFFECTS: readonly CommandEffect[] = ['relaunch'];
const DIALOG_SWITCH_EFFECTS: readonly CommandEffect[] = ['dialog', 'relaunch'];

/**
 * Registers the project commands (window level, AI02: editor-main.tsx) and routes the File menu's
 * clicks to them. `project.openRecent`'s folder list follows main's recent list. Returns stop.
 */
export function startProjectCommands(
  reg: CommandRegistry,
  unsavedCode: () => readonly string[],
): () => void {
  const run = (flow: ProjectFlow) => void runPageProjectFlow(flow, unsavedCode);
  const offFixed = registerCommands(reg, [
    {
      id: 'project.new',
      title: 'New Project...',
      run: () => run({ command: PROJECT_COMMANDS.new }),
      effects: DIALOG_SWITCH_EFFECTS,
    },
    {
      id: 'project.open',
      title: 'Open Project...',
      run: () => run({ command: PROJECT_COMMANDS.open }),
      effects: DIALOG_SWITCH_EFFECTS,
    },
    {
      id: 'project.sample',
      title: 'Open the Sample Project',
      run: () => run({ command: 'project.sample' }),
      effects: SWITCH_EFFECTS,
    },
  ]);
  // Open Recent takes the folder as its argument: the palette completes it from the recent list
  const recentCommand = (existing: readonly string[]) =>
    registerCommands(reg, [
      {
        id: PROJECT_COMMANDS.openRecent,
        title: 'Open Recent Project',
        run: (args) => {
          const path = pathArg(args);
          if (path) run({ command: PROJECT_COMMANDS.openRecent, path });
        },
        enabled: (args) =>
          args === undefined ? existing.length > 0 : existing.includes(pathArg(args) ?? ''),
        disabledReason: 'No such folder in the recent projects',
        effects: SWITCH_EFFECTS,
        args: { schema: enumArgSchema(existing) },
      },
    ]);
  let existing: readonly string[] = [];
  let offRecent = recentCommand(existing);
  let live = true;
  const setRecent = (recent: readonly RecentProject[]) => {
    const next = recent.filter((r) => r.exists).map((r) => r.path);
    if (!live || next.join('\n') === existing.join('\n')) return;
    existing = next;
    offRecent();
    offRecent = recentCommand(existing); // re-registered when the recent list changes
  };
  const api = window.api?.project;
  void api?.recent().then(setRecent, () => {});
  // RV01: the File menu's Remove Missing / Clear Recent change the list in main
  const offRecentChanged = api?.onRecentChanged?.(setRecent);
  // RV01: the switch flow asks about an active recording: keep this window's capture status live
  startSourceStore(getSourceStore());
  const offMenu = window.api?.menu.onProject((req) => {
    execCommand(reg, req.command, req.path);
  });
  return () => {
    live = false;
    offFixed();
    offRecent();
    offRecentChanged?.();
    offMenu?.();
  };
}
