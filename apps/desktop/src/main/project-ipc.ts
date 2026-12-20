import { app, ipcMain } from 'electron';
import { dirname, isAbsolute } from 'node:path';
import { CHANNELS } from '../shared/channels';
import type { ChooseStart } from '../shared/folder-browse';
import {
  isProjectSwitch,
  type ImportAsk,
  type ProjectChoice,
  type RecentProject,
} from '../shared/project-switch';
import {
  checkNewTarget,
  checkOpenTarget,
  createFolder,
  defaultPlaces,
  listFolders,
} from './folder-browse';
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
 * Project IPC (PJ02, decision 0016): which project is open, the recent list, the in-app folder
 * browser's file access and the switch (which relaunches the app). Editor role only (the output window never
 * opens projects). The renderer flushes the scene autosave and stops Play BEFORE it calls
 * `projectSwitch` (renderer/src/projects/); `projectChoose` is only the dialog, so cancelling it
 * changes nothing.
 */

/** e2e builds only (RENDER_RIFF_E2E, unpackaged): a test may set the answers (`__renderRiffProjectDialogs`) instead of driving the in-app browser; unset = the real browser. */
type DialogHook = {
  new?: string | null;
  open?: string | null;
  /** PJ04: the import checkbox (default on); null = cancel the New Project. */
  import?: boolean | null;
};
const testHook = (): DialogHook | null =>
  !app.isPackaged && process.env['RENDER_RIFF_E2E'] === '1'
    ? ((globalThis as { __renderRiffProjectDialogs?: DialogHook }).__renderRiffProjectDialogs ??
      null) // unset = the real in-app browser (e2e/project-picker.spec.ts)
    : null;

/**
 * UI04 (decision 0017): Open / New Project choose their folder in the editor's own folder browser,
 * not an OS dialog. `project:choose` only says where the browser starts (the last used parent, else
 * the last project's parent, else home); the browser lists folders through `project:browse-list`;
 * `project:choose-confirm` checks the folder and records it as this flow's answer (what
 * `project:switch` accepts). An e2e build answers `project:choose` from the test hook instead.
 */
async function chooseStart(
  kind: ProjectChoice,
  lastParent: string | null,
  chosen: ChosenFolders,
): Promise<ChooseStart> {
  const hook = testHook();
  if (hook) return { mode: 'hook', path: (chosen[kind] = hook[kind] ?? null) }; // no browser under e2e
  const places = await defaultPlaces();
  const last = readProjectsSync(projectsPath(app.getPath('userData'))).last;
  for (const c of [lastParent, last ? dirname(last) : null])
    if (c && (await checkOpenTarget(c)).ok) return { mode: 'picker', start: c, places };
  return { mode: 'picker', start: places[0]!.path, places };
}

/** PJ04 / UI04: the import question's counts (asked in the editor), nothing, or the e2e answer. */
async function importAsk(): Promise<ImportAsk> {
  const summary = await importOffer();
  if (summary.total === 0) return { mode: 'none' };
  const hook = testHook();
  if (hook)
    return {
      mode: 'hook',
      answer: hook.import === null ? 'cancel' : { import: hook.import ?? true },
    };
  return { mode: 'ask', summary };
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
  let lastParent: string | null = null; // the folder the browser opens at next (UI04)
  guardedHandle(
    ipcMain,
    CHANNELS.projectChoose,
    (_e, kind: unknown) => {
      if (kind !== 'new' && kind !== 'open') throw new Error('invalid project choice');
      return chooseStart(kind, lastParent, chosen);
    },
    editor,
  );
  guardedHandle(
    ipcMain,
    CHANNELS.projectChooseConfirm,
    async (_e, kind: unknown, path: unknown) => {
      if (kind !== 'new' && kind !== 'open') throw new Error('invalid project choice');
      if (typeof path !== 'string') throw new Error('invalid project folder');
      const r = await (kind === 'new' ? checkNewTarget(path) : checkOpenTarget(path));
      if (r.ok) {
        chosen[kind] = r.path;
        lastParent = dirname(r.path);
      }
      return r;
    },
    editor,
  );
  guardedHandle(
    ipcMain,
    CHANNELS.projectBrowseList,
    (_e, path: unknown, showHidden: unknown) => {
      if (typeof path !== 'string' || typeof showHidden !== 'boolean')
        throw new Error('invalid folder listing');
      return listFolders(path, { showHidden });
    },
    editor,
  );
  guardedHandle(
    ipcMain,
    CHANNELS.projectBrowseCreate,
    (_e, parent: unknown, name: unknown) => {
      if (typeof parent !== 'string' || typeof name !== 'string')
        throw new Error('invalid folder name');
      return createFolder(parent, name);
    },
    editor,
  );
  guardedHandle(ipcMain, CHANNELS.projectChooseImport, () => importAsk(), editor);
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
