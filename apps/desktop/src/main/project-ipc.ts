import { app, BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { isAbsolute } from 'node:path';
import { CHANNELS } from '../shared/channels';
import {
  formatImportSummary,
  isProjectSwitch,
  type ImportSummary,
  type ProjectChoice,
  type ProjectImportAnswer,
  type RecentProject,
} from '../shared/project-switch';
import { guardedHandle } from './ipc-guard';
import {
  importOffer,
  newProjectAt,
  openSampleProject,
  projectInfo,
  setProjectRoot,
} from './project';
import { goneFolders, listRecent } from './project-recent';
import {
  clearRecentProjects,
  projectsPath,
  readProjectsSync,
  removeMissingProjects,
  removeRecentProject,
  writeProjects,
  type Projects,
} from './projects-file';

/**
 * Project IPC (PJ02, decision 0016): which project is open, the recent list, the native folder
 * dialogs and the switch (which relaunches the app). Editor role only (the output window never
 * opens projects). The renderer flushes the scene autosave and stops Play BEFORE it calls
 * `projectSwitch` (renderer/src/projects/); `projectChoose` is only the dialog, so cancelling it
 * changes nothing.
 */

/** e2e builds only (RENDER_RIFF_E2E, unpackaged): the native dialog cannot be driven, so a test sets the answers. */
type DialogHook = {
  new?: string | null;
  open?: string | null;
  /** PJ04: the import checkbox (default on); null = cancel the New Project. */
  import?: boolean | null;
};
const testHook = (): DialogHook | null =>
  !app.isPackaged && process.env['RENDER_RIFF_E2E'] === '1'
    ? ((globalThis as { __renderRiffProjectDialogs?: DialogHook }).__renderRiffProjectDialogs ?? {})
    : null;

async function chooseFolder(kind: ProjectChoice, e: IpcMainInvokeEvent): Promise<string | null> {
  const hook = testHook();
  if (hook) return hook[kind] ?? null; // never open a real dialog under e2e
  const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
  if (kind === 'new') {
    // one dialog gives the parent folder and the name: the chosen path is the new project folder
    const opts = {
      title: 'New Project',
      message: 'Choose where to create the project folder, and name it',
      nameFieldLabel: 'Project name',
      buttonLabel: 'Create Project',
      properties: ['createDirectory', 'showOverwriteConfirmation'],
    } satisfies Electron.SaveDialogOptions;
    const r = await (win ? dialog.showSaveDialog(win, opts) : dialog.showSaveDialog(opts));
    return r.canceled || !r.filePath ? null : r.filePath;
  }
  const opts = {
    title: 'Open Project',
    message: 'Choose a project folder',
    buttonLabel: 'Open Project',
    properties: ['openDirectory', 'createDirectory'],
  } satisfies Electron.OpenDialogOptions;
  const r = await (win ? dialog.showOpenDialog(win, opts) : dialog.showOpenDialog(opts));
  return r.canceled ? null : (r.filePaths[0] ?? null);
}

/** PJ04: the import question: a native confirm with a default-on checkbox and the counts. */
async function askImport(
  summary: ImportSummary,
  e: IpcMainInvokeEvent,
): Promise<ProjectImportAnswer> {
  const hook = testHook();
  if (hook) return hook.import === null ? 'cancel' : { import: hook.import ?? true };
  const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
  const opts = {
    type: 'question',
    title: 'New Project',
    message: 'Import the current work into the new project?',
    detail: `The new project starts from the sample. Files found in the current folder:\n\n${formatImportSummary(summary)}\n\nNothing is moved or deleted from the current folder.`,
    buttons: ['Create Project', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
    checkboxLabel: 'Import the current work into the new project',
    checkboxChecked: true,
  } satisfies Electron.MessageBoxOptions;
  const r = await (win ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts));
  return r.response === 1 ? 'cancel' : { import: r.checkboxChecked };
}

/** RV01: async (bounded probes): a hung mount in the list never blocks main. */
export function readRecentProjects(userData = app.getPath('userData')): Promise<RecentProject[]> {
  return listRecent(readProjectsSync(projectsPath(userData)));
}

/** Rewrite projects.json (serialized with the other writers by the sync read + atomic rename). */
export async function updateProjects(
  edit: (p: Projects) => Projects,
  userData = app.getPath('userData'),
): Promise<RecentProject[]> {
  const file = projectsPath(userData);
  await writeProjects(file, edit(readProjectsSync(file)));
  return readRecentProjects(userData);
}

/** Remove Missing: only folders that are really gone (a folder that timed out is kept). */
export async function removeMissingRecent(
  userData = app.getPath('userData'),
): Promise<RecentProject[]> {
  const gone = await goneFolders(readProjectsSync(projectsPath(userData)).recent);
  return updateProjects((p) => removeMissingProjects(p, (x) => !gone.has(x)), userData);
}

/**
 * RV01 (review try-out authz L): `project:switch` only takes a folder main handed out itself: the
 * last answer of this flow's native dialog (New / Open), or an entry of the recent list (Open
 * Recent, the picker). A page cannot make main create / open an arbitrary path. Plain data.
 */
export type ChosenFolders = { new: string | null; open: string | null };

export function switchPathAllowed(
  target: { kind: 'new' | 'open'; path: string },
  chosen: ChosenFolders,
  recent: readonly string[],
): boolean {
  if (target.kind === 'new') return chosen.new === target.path;
  return chosen.open === target.path || recent.includes(target.path);
}

export function registerProjectIpc(onRecentChanged: () => void): void {
  const editor = ['editor'] as const;
  const chosen: ChosenFolders = { new: null, open: null };
  const changed = async (edit: (p: Projects) => Projects) => {
    const list = await updateProjects(edit);
    onRecentChanged();
    return list;
  };
  guardedHandle(ipcMain, CHANNELS.projectInfo, () => projectInfo(), editor);
  guardedHandle(ipcMain, CHANNELS.projectRecent, () => readRecentProjects(), editor);
  guardedHandle(
    ipcMain,
    CHANNELS.projectChoose,
    (e, kind: unknown) => {
      if (kind !== 'new' && kind !== 'open') throw new Error('invalid project choice');
      return chooseFolder(kind, e).then((folder) => (chosen[kind] = folder));
    },
    editor,
  );
  guardedHandle(
    ipcMain,
    CHANNELS.projectChooseImport,
    async (e): Promise<ProjectImportAnswer> => {
      const summary = await importOffer();
      return summary.total === 0 ? { import: false } : askImport(summary, e);
    },
    editor,
  );
  guardedHandle(
    ipcMain,
    CHANNELS.projectSwitch,
    async (_e, target: unknown) => {
      if (!isProjectSwitch(target)) throw new Error('invalid project switch');
      if (target.kind === 'sample') return openSampleProject();
      if (!isAbsolute(target.path)) throw new Error('project folder must be absolute');
      const recent = readProjectsSync(projectsPath(app.getPath('userData'))).recent;
      if (!switchPathAllowed(target, chosen, recent))
        throw new Error('project folder was not chosen in the dialog or the recent list');
      chosen[target.kind] = null; // one answer, one switch
      return target.kind === 'new'
        ? newProjectAt(target.path, target.importWork === true)
        : setProjectRoot(target.path);
    },
    editor,
  );
  guardedHandle(ipcMain, CHANNELS.projectClearRecent, () => changed(clearRecentProjects), editor);
  guardedHandle(
    ipcMain,
    CHANNELS.projectRemoveRecent,
    (_e, path: unknown) => {
      if (typeof path !== 'string' || path === '') throw new Error('invalid project folder');
      return changed((p) => removeRecentProject(p, path));
    },
    editor,
  );
}
