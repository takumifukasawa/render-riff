/**
 * Switching projects from the editor (PJ02, decision 0016). Main relaunches the app on a switch, so
 * nothing the editor holds survives: BEFORE it asks main, the editor stops Play (P404: the Play-time
 * edits are a throw-away override, the authored scene is what is saved) and flushes the scene
 * autosave, so no authored edit is lost. A confirm dialog appears only for what cannot be saved
 * for the user: a scene write that failed, or edited shader text that was not saved to its file
 * (Cmd/Ctrl+S saves a shader; it is never auto-saved). Plain data + functions; the page's real
 * controllers are wired in `useProjectCommands` (project-commands.ts).
 */
import type { ProjectApi } from '../../../shared/preload-api';
import { PROJECT_COMMANDS, type ProjectChoice } from '../../../shared/project-switch';

export type SwitchPrepDeps = {
  playing(): boolean;
  stop(): void;
  /** Save the pending scene edits now; true when nothing is left unsaved. */
  flushScene(): Promise<boolean>;
  /** Names of the shader functions with unsaved text. */
  unsavedCode(): readonly string[];
  confirm(message: string): boolean;
};

/** Make the switch safe; false = the user chose to stay (nothing to relaunch). */
export async function prepareProjectSwitch(d: SwitchPrepDeps): Promise<boolean> {
  if (d.playing()) d.stop();
  const saved = await d.flushScene().catch(() => false);
  if (!saved) {
    const ok = d.confirm(
      'The scene could not be saved. Switch project anyway and lose the unsaved scene edits?',
    );
    if (!ok) return false;
  }
  const code = d.unsavedCode();
  if (code.length > 0) {
    const ok = d.confirm(
      `Unsaved shader edits (${code.join(', ')}) will be lost when the project switches. Switch anyway?`,
    );
    if (!ok) return false;
  }
  return true;
}

export type ProjectFlowDeps = {
  api: Pick<ProjectApi, 'choose' | 'chooseImport' | 'switchTo'>;
  prepare(): Promise<boolean>;
  onError(message: string): void;
};

export type ProjectFlow =
  | { command: typeof PROJECT_COMMANDS.new }
  | { command: typeof PROJECT_COMMANDS.open }
  | { command: typeof PROJECT_COMMANDS.openRecent; path: string }
  | { command: 'project.sample' };

/**
 * One File-menu action: the dialog first (cancelling changes nothing, Play keeps running), then
 * the preparation, then main creates / opens and relaunches.
 */
export async function runProjectFlow(d: ProjectFlowDeps, flow: ProjectFlow): Promise<void> {
  try {
    const choice: ProjectChoice | null =
      flow.command === PROJECT_COMMANDS.new
        ? 'new'
        : flow.command === PROJECT_COMMANDS.open
          ? 'open'
          : null;
    let path: string | null = flow.command === PROJECT_COMMANDS.openRecent ? flow.path : null;
    if (choice) {
      path = await d.api.choose(choice);
      if (path === null) return;
    }
    // PJ04: New Project may offer to import the current work (asked before Play stops; cancel = nothing happens)
    let importWork = false;
    if (choice === 'new') {
      const a = await d.api.chooseImport();
      if (a === 'cancel') return;
      importWork = a.import;
    }
    if (!(await d.prepare())) return;
    if (flow.command === 'project.sample') await d.api.switchTo({ kind: 'sample' });
    else if (path !== null && choice === 'new')
      await d.api.switchTo({ kind: 'new', path, importWork });
    else if (path !== null) await d.api.switchTo({ kind: 'open', path });
  } catch (e) {
    d.onError(e instanceof Error ? e.message : String(e));
  }
}
