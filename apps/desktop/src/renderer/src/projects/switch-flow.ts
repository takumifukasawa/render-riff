/**
 * Switching projects from the editor (PJ02, decision 0016). Main relaunches the app on a switch, so
 * nothing the editor holds survives: BEFORE it asks main, the editor stops Play (P404: the Play-time
 * edits are a throw-away override, the authored scene is what is saved) and flushes the scene
 * autosave, so no authored edit is lost. A question appears only for what cannot be saved for the
 * user: a scene write that failed, or edited shader text that was not saved to its file
 * (Cmd/Ctrl+S saves a shader; it is never auto-saved). PF04: the questions are asked in the
 * editor's notice strip (scene/scene-notice.ts), never a native dialog (background mode: nothing
 * may come to the front); "the write failed" is what the autosave recorded (`flushEditorScene`),
 * not `pending` (an edit made during the flush's round trip set it again). Plain data +
 * functions; the page's real controllers are wired in `startProjectCommands` (project-commands.ts).
 */
import type { BrowseResult, FolderPlace } from '../../../shared/folder-browse';
import type { ProjectApi } from '../../../shared/preload-api';
import {
  PROJECT_COMMANDS,
  type ImportSummary,
  type ProjectChoice,
  type ProjectImportAnswer,
} from '../../../shared/project-switch';

export type SwitchPrepDeps = {
  playing(): boolean;
  stop(): void;
  /** Save the pending scene edits now; false when the write failed (PF04: not "still pending"). */
  flushScene(): Promise<boolean>;
  /** Names of the shader functions with unsaved text. */
  unsavedCode(): readonly string[];
  /** RV01: a capture recording is running. */
  recording(): boolean;
  /** RV01: stop the recording and wait until its file is finalized. */
  stopRecording(): Promise<void>;
  /** PF04: ask in the editor (the notice strip); resolves true for `ok`, false for Cancel. */
  ask(message: string, ok: string): Promise<boolean>;
};

const askLoss = (d: SwitchPrepDeps): Promise<boolean> =>
  d.ask(
    'The scene could not be saved. Switch project anyway and lose the unsaved scene edits?',
    'Switch anyway',
  );

/** Make the switch safe; false = the user chose to stay (nothing to relaunch). */
export async function prepareProjectSwitch(d: SwitchPrepDeps): Promise<boolean> {
  // RV01: asked before anything stops (no = nothing changed); main's quit also finalizes it
  if (d.recording()) {
    const ok = await d.ask(
      'A recording is running. Stop and save the recording, then switch project?',
      'Stop recording and switch',
    );
    if (!ok) return false;
    await d.stopRecording().catch(() => {}); // main's before-quit finalizer is the backstop
  }
  if (d.playing()) d.stop();
  const saved = await d.flushScene().catch(() => false);
  if (!saved && !(await askLoss(d))) return false;
  const code = d.unsavedCode();
  if (code.length > 0) {
    const ok = await d.ask(
      `Unsaved shader edits (${code.join(', ')}) will be lost when the project switches. Switch anyway?`,
      'Switch anyway',
    );
    if (!ok) return false;
  }
  // PF04: an edit made while the flush's write or a question was open is saved now, before main
  // switches (a pagehide flush stays the backstop for one made during this last round trip)
  return (await d.flushScene().catch(() => false)) || !saved || askLoss(d);
}

/**
 * RV01 (review try-out L4): one project flow at a time per page: `running` while a flow is in its
 * dialogs / preparation / main call (a second File-menu / palette / key / picker action is
 * ignored). Once main accepted a switch it refuses every further one while the app quits into
 * the new project (main/project-root.ts `runGatedSwitch`).
 */
export type ProjectFlowGuard = { running: boolean };

export function createProjectFlowGuard(): ProjectFlowGuard {
  return { running: false };
}

/** UI04: the in-app dialogs a flow asks through (projects/project-dialogs.ts; never an OS dialog). */
export type ProjectFlowUi = {
  /**
   * The folder browser. `confirm` checks the folder the user picks (main: exists / empty / records
   * it); a refusal stays inside the browser. null = cancelled.
   */
  pickFolder(
    kind: ProjectChoice,
    start: string,
    places: readonly FolderPlace[],
    confirm: (path: string) => Promise<BrowseResult<{ path: string }>>,
  ): Promise<string | null>;
  /** The "import the current work?" question with the counts (default on). */
  askImport(summary: ImportSummary): Promise<ProjectImportAnswer>;
};

export type ProjectFlowDeps = {
  api: Pick<ProjectApi, 'choose' | 'confirmChoice' | 'chooseImport' | 'switchTo'>;
  ui: ProjectFlowUi;
  prepare(): Promise<boolean>;
  onError(message: string): void;
  guard: ProjectFlowGuard;
  /**
   * R704: called once the switch is really going ahead (the folder chosen, the questions
   * answered, Play stopped, the scene flushed), right before main switches and relaunches. The
   * external API answers `{relaunch: true}` here (awaited, so the answer can leave first).
   */
  onProceed?(): Promise<void> | void;
};

export type ProjectFlow =
  | { command: typeof PROJECT_COMMANDS.new }
  | { command: typeof PROJECT_COMMANDS.open }
  | { command: typeof PROJECT_COMMANDS.openRecent; path: string }
  | { command: 'project.sample' };

/**
 * One File-menu action: the folder browser first (cancelling changes nothing, Play keeps running), then
 * the preparation, then main creates / opens and relaunches. Resolves to the error message of a
 * failed switch (also passed to `onError`), else null.
 */
export async function runProjectFlow(
  d: ProjectFlowDeps,
  flow: ProjectFlow,
): Promise<string | null> {
  if (d.guard.running) return null;
  d.guard.running = true;
  try {
    const choice: ProjectChoice | null =
      flow.command === PROJECT_COMMANDS.new
        ? 'new'
        : flow.command === PROJECT_COMMANDS.open
          ? 'open'
          : null;
    let path: string | null = flow.command === PROJECT_COMMANDS.openRecent ? flow.path : null;
    if (choice) {
      const start = await d.api.choose(choice);
      path =
        start.mode === 'hook'
          ? start.path // an e2e build answered
          : await d.ui.pickFolder(choice, start.start, start.places, (p) =>
              d.api.confirmChoice(choice, p),
            );
      if (path === null) return null;
    }
    // PJ04: New Project may offer to import the current work (asked before Play stops; cancel = nothing happens)
    let importWork = false;
    if (choice === 'new') {
      const ask = await d.api.chooseImport();
      const a =
        ask.mode === 'none'
          ? { import: false }
          : ask.mode === 'hook'
            ? ask.answer
            : await d.ui.askImport(ask.summary);
      if (a === 'cancel') return null;
      importWork = a.import;
    }
    if (!(await d.prepare())) return null;
    await d.onProceed?.();
    if (flow.command === 'project.sample') await d.api.switchTo({ kind: 'sample' });
    else if (path !== null && choice === 'new')
      await d.api.switchTo({ kind: 'new', path, importWork });
    else if (path !== null) await d.api.switchTo({ kind: 'open', path });
    return null;
  } catch (e) {
    const message = ipcErrorText(e instanceof Error ? e.message : String(e));
    d.onError(message);
    return message;
  } finally {
    d.guard.running = false;
  }
}

/** RV01: the user-facing part of an IPC rejection ("Error invoking remote method 'x': Error: m" -> "m"). */
export function ipcErrorText(message: string): string {
  return message.replace(/^Error invoking remote method '[^']*': (?:[A-Za-z]*Error: )?/, '');
}
