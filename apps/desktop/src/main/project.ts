/**
 * The project of this app run (PJ01, decision 0016), Electron side: `projectRoot()` is the ONE
 * folder every project-file IPC is rooted at (sketch files + LUT list: sketch-files-ipc.ts, scene
 * files: scene-ipc.ts, the per-project layout hook: ui-layout-ipc.ts). Resolved once (switching
 * relaunches the app), see project-root.ts for the order. App data (layout, MIDI, last-good,
 * placement, Play settings, recordings, projects.json) stays in userData.
 * PJ02: `projectInfo()` (name + first-start picker flag), `setProjectRoot` for the File menu.
 */
import { app } from 'electron';
import { statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ProjectInfo } from '../shared/project-switch';
import {
  ensureProjectFile,
  resolveProjectRoot,
  sampleProjectDir,
  shouldShowPicker,
  switchProject,
  type ProjectOpen,
  type ProjectRootSource,
} from './project-root';
import { copyUserWork, findUserWork, summarizeUserWork, type UserWorkMode } from './project-import';
import { createProjectFromSample } from './project-new';
import { projectsPath, readProjectsSync } from './projects-file';

let resolved: { root: string; source: ProjectRootSource } | null = null;
let opened: Promise<ProjectOpen | null> | null = null;

function resolveOnce(): { root: string; source: ProjectRootSource } {
  resolved ??= resolveProjectRoot({
    packaged: app.isPackaged,
    userData: app.getPath('userData'),
    appPath: app.getAppPath(),
    env: process.env,
    last: readProjectsSync(projectsPath(app.getPath('userData'))).last,
    isDir: (p) => statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false,
  });
  return resolved;
}

export function projectRoot(): string {
  return resolveOnce().root;
}

/** At start: write project.json into a project folder that has none (name = folder name). */
export function openProjectAtStart(): Promise<void> {
  const root = projectRoot();
  opened = ensureProjectFile(root).then(
    (o) => o,
    (e: unknown) => {
      console.log(`[project] could not open ${root}: ${String(e)}`);
      return null;
    },
  );
  return opened.then(() => undefined);
}

/** The open project's name and whether the first-start picker shows (the editor asks at boot). */
export async function projectInfo(): Promise<ProjectInfo> {
  const { root, source } = resolveOnce();
  const o = await (opened ?? openProjectAtStart().then(() => opened));
  return {
    root,
    name: o?.project.name ?? root,
    showPicker: shouldShowPicker({ packaged: app.isPackaged, source, env: process.env }),
  };
}

/** e2e builds only (the same gate as main's compiler hook): the test sees the switch, nothing exits. */
const e2e = () => !app.isPackaged && process.env['RENDER_RIFF_E2E'] === '1';

/**
 * Switch to the project in `folder` (File > Open / Open Recent call this): records it in
 * `<userData>/projects.json` and relaunches the app, which then opens it. Rejects (no relaunch)
 * when the folder does not exist. Under e2e the relaunch is replaced by pushing the folder onto
 * `globalThis.__renderRiffProjectSwitches` (a Playwright test reads it; the app keeps running).
 */
export function setProjectRoot(folder: string): Promise<void> {
  return switchProject(folder, {
    userData: app.getPath('userData'),
    env: process.env,
    relaunch: () => {
      if (e2e()) {
        const g = globalThis as { __renderRiffProjectSwitches?: string[] };
        (g.__renderRiffProjectSwitches ??= []).push(folder);
        return;
      }
      app.relaunch();
      app.exit(0);
    },
  });
}

function sampleDir(): string {
  return sampleProjectDir({
    packaged: app.isPackaged,
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
    env: process.env,
  });
}

/**
 * PJ04: the files of the current root that are the user's own work, when New Project may offer to
 * import them: only when the root is the fallback (dev: repo `sketches/`; packaged:
 * `<userData>/sketches`; the e2e override counts as one), never a recorded project (copying one
 * project into another is out of scope). Empty = nothing to offer.
 */
export async function importableWork(): Promise<string[]> {
  const { root, source } = resolveOnce();
  if (source === 'last') return [];
  const sample = sampleDir();
  // dev git mode only for the repo's own sketches/ (an e2e copy or a packaged root is compared)
  const isSampleItself = resolve(root) === resolve(sample);
  const modes: UserWorkMode[] =
    !app.isPackaged && isSampleItself ? ['git', 'entries'] : ['compare'];
  for (const mode of modes) {
    const files = await findUserWork({ root, sampleDir: sample, mode }).catch(() => null);
    if (files !== null) return files;
  }
  return [];
}

export async function importOffer() {
  return summarizeUserWork(await importableWork());
}

/**
 * File > New Project: create `target` from the sample project, optionally copy the current work on
 * top of it (PJ04; the old root is only read), then switch to it.
 */
export async function newProjectAt(target: string, importWork = false): Promise<void> {
  const files = importWork ? await importableWork() : [];
  await createProjectFromSample(sampleDir(), target);
  if (files.length > 0) await copyUserWork(resolveOnce().root, target, files);
  await setProjectRoot(target);
}

/**
 * "Open the sample project": dev = the repo's sketches/ itself; packaged = a copy of the shipped
 * sample in `<userData>/sample-project`, made once (the user edits their copy, never the bundle).
 */
export async function openSampleProject(): Promise<void> {
  if (!app.isPackaged) return setProjectRoot(sampleDir());
  const copy = join(app.getPath('userData'), 'sample-project');
  if (!statSync(copy, { throwIfNoEntry: false }))
    await createProjectFromSample(sampleDir(), copy, 'Sample');
  return setProjectRoot(copy);
}
