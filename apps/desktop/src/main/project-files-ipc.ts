/**
 * PB02 (decision 0016 Q124): the Project panel's file operations as editor-only IPC
 * (`project:files-*`, role-checked like project-ipc.ts; `project-files-ipc.test.ts`). The
 * operations themselves are main/project-files.ts, rooted at `projectRoot()`.
 *
 * New Shader writes the SDF map template (`DEFAULT_SDF_MAP_GLSL`): the shader text the app itself
 * writes for a new scene object's file (T416), so a new shader in `sdf/` is usable right away.
 * A folder of `SHADER_TEMPLATES` has its own.
 *
 * e2e builds only (unpackaged + RENDER_RIFF_E2E=1, like `__renderRiffProjectDialogs`): the OS side
 * is recorded on main's globals instead of touching the user's trash, Finder and clipboard:
 * `__renderRiffTrashed` ({from, to}: the item is moved into a temp folder, not the trash; MD1:
 * the folder is removed when the app quits),
 * `__renderRiffRevealed` (paths), `__renderRiffClipboard` (texts).
 */
import { app, clipboard, ipcMain, shell } from 'electron';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import {
  DEFAULT_POST_GLSL,
  DEFAULT_SDF_MAP_GLSL,
  DEFAULT_SURFACE_GLSL,
  POST_DIR,
} from '@render-riff/features';
import { MATERIALS_DIR } from '@render-riff/scene';
import { CHANNELS } from '../shared/channels';
import { isProjectFileTarget } from '../shared/project-files';
import { guardedHandle } from './ipc-guard';
import { scanSceneRefs } from './project-files-refs';
import { projectRoot } from './project';
import {
  copyItemPath,
  newFolder,
  newShader,
  renameItem,
  revealItem,
  trashItems,
  type FileOpsHost,
} from './project-files';
import type { WriteGate } from './write-gate';

type E2eGlobals = {
  __renderRiffTrashed?: { from: string; to: string }[];
  __renderRiffRevealed?: string[];
  __renderRiffClipboard?: string[];
};

const e2e = () => !app.isPackaged && process.env['RENDER_RIFF_E2E'] === '1';

let e2eTrashDir: string | null = null;
let e2eTrashSeq = 0;

/**
 * MD1: this process's own trash folder, removed on quit. Only the path `mkdtempSync` returned here
 * is ever removed (no argument, no search for others), and only the e2e host below calls this.
 */
function makeE2eTrashDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rr-e2e-trash-'));
  app.once('will-quit', () => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch (e) {
      console.warn(`[e2e] could not remove ${dir}: ${String(e)}`);
    }
  });
  return dir;
}

/** New Shader in these folders: a file of the kind the folder is for. */
export const SHADER_TEMPLATES: ReadonlyMap<string, string> = new Map([
  [POST_DIR, DEFAULT_POST_GLSL],
  [MATERIALS_DIR, DEFAULT_SURFACE_GLSL],
]);

/** The OS side: the real trash / Finder / clipboard, or (e2e builds) a record of each call. */
export function fileOpsHost(
  recordingsDir: string,
  sceneGuard: FileOpsHost['sceneGuard'],
  gate: WriteGate,
): FileOpsHost {
  const base = {
    root: projectRoot(),
    recordingsDir,
    shaderTemplate: DEFAULT_SDF_MAP_GLSL,
    shaderTemplates: SHADER_TEMPLATES,
    sceneGuard,
    gate,
  };
  if (!e2e())
    return {
      ...base,
      trash: (abs) => shell.trashItem(abs),
      reveal: (abs) => shell.showItemInFolder(abs),
      copy: (text) => clipboard.writeText(text),
    };
  const g = globalThis as E2eGlobals;
  return {
    ...base,
    trash: async (abs) => {
      e2eTrashDir ??= makeE2eTrashDir();
      const to = join(e2eTrashDir, String(++e2eTrashSeq));
      mkdirSync(to);
      await rename(abs, join(to, basename(abs)));
      (g.__renderRiffTrashed ??= []).push({ from: abs, to: join(to, basename(abs)) });
    },
    reveal: (abs) => void (g.__renderRiffRevealed ??= []).push(abs),
    copy: (text) => void (g.__renderRiffClipboard ??= []).push(text),
  };
}

/**
 * `sceneGuard` (PB04 / PF01, scene-ipc.ts): runs Rename / Delete with the open scenes, which they
 * refuse, in the queue scene loads use. `gate` (RQ1): the one the sketch, scene and timeline IPC
 * save through.
 */
export function registerProjectFilesIpc(
  recordingsDir: () => string,
  sceneGuard: FileOpsHost['sceneGuard'],
  midiTargetsChanged: NonNullable<FileOpsHost['midiTargetsChanged']>,
  gate: WriteGate,
): void {
  const editor = ['editor'] as const;
  let host: FileOpsHost | null = null;
  const h = () =>
    (host ??= { ...fileOpsHost(recordingsDir(), sceneGuard, gate), midiTargetsChanged });
  guardedHandle(
    ipcMain,
    CHANNELS.projectFilesNewFolder,
    (_e, parent: unknown) => newFolder(h(), parent),
    editor,
  );
  guardedHandle(
    ipcMain,
    CHANNELS.projectFilesNewShader,
    (_e, parent: unknown) => newShader(h(), parent),
    editor,
  );
  guardedHandle(
    ipcMain,
    CHANNELS.projectFilesRename,
    (_e, path: unknown, name: unknown, functions?: unknown) =>
      renameItem(h(), path, name, functions),
    editor,
  );
  guardedHandle(
    ipcMain,
    CHANNELS.projectFilesTrash,
    (_e, paths: unknown) => trashItems(h(), paths),
    editor,
  );
  guardedHandle(
    ipcMain,
    CHANNELS.projectFilesReveal,
    async (_e, target: unknown) => {
      if (!isProjectFileTarget(target)) throw new Error('invalid project file target');
      return revealItem(h(), target);
    },
    editor,
  );
  guardedHandle(
    ipcMain,
    CHANNELS.projectFilesCopyPath,
    async (_e, target: unknown, absolute: unknown) => {
      if (!isProjectFileTarget(target)) throw new Error('invalid project file target');
      if (typeof absolute !== 'boolean') throw new Error('invalid copy path flag');
      return copyItemPath(h(), target, absolute);
    },
    editor,
  );
  // PF01: read-only, no arguments (the scan is bounded: project-files-refs.ts)
  guardedHandle(ipcMain, CHANNELS.projectFilesReferences, () => scanSceneRefs(h().root), editor);
}
