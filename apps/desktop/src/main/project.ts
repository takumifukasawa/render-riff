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
import type { ProjectInfo, ProjectNote } from '../shared/project-switch';
import {
  createSwitchGate,
  ensureProjectFile,
  relaunchViaQuit,
  resolveProjectRoot,
  runGatedSwitch,
  sampleProjectDir,
  shouldShowPicker,
  switchProject,
  type ProjectOpen,
  type ProjectRootSource,
} from './project-root';
import {
  copyUserWork,
  findUserWork,
  summarizeUserWork,
  userWorkModes,
  type UserWork,
} from './project-import';
import { createProjectFromSample, removeCreatedProject } from './project-new';
import { projectsPath, readProjectsSync } from './projects-file';
import { migrateSceneSurface } from './surface-migration';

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

let notes: ProjectNote[] = [];

/**
 * At start, before a window reads the project: write project.json into a project folder that has
 * none (name = folder name), then turn an edited `scene.surface` into a material (M2c).
 */
export function openProjectAtStart(): Promise<void> {
  const root = projectRoot();
  opened = ensureProjectFile(root).then(
    async (o) => {
      notes = await migrateSceneSurface(root);
      for (const n of notes) console.log(`[project] ${n.message}`);
      return o;
    },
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
    ...(notes.length > 0 ? { notes } : {}),
  };
}

/** e2e builds only (the same gate as main's compiler hook): the test sees the switch, nothing exits. */
const e2e = () => !app.isPackaged && process.env['RENDER_RIFF_E2E'] === '1';

/**
 * MS1: how a switch quits. The editor asked about unsaved shader text before it switched, so main
 * sets the quit that does not ask again (index.ts).
 */
let quitForSwitch: () => void = () => app.quit();
export function setQuitForSwitch(quit: () => void): void {
  quitForSwitch = quit;
}

/** RV01: one switch at a time; none at all once the app is quitting into the new project. */
const gate = createSwitchGate();

/**
 * Switch to the project in `folder` (File > Open / Open Recent call this): records it in
 * `<userData>/projects.json` and relaunches the app, which then opens it. Rejects (no relaunch)
 * when the folder does not exist. Under e2e the relaunch is replaced by pushing the folder onto
 * `globalThis.__renderRiffProjectSwitches` (a Playwright test reads it; the app keeps running).
 * RV01: the relaunch goes through `app.quit()` (before-quit finalizes a recording, the pages get
 * their pagehide flushes), never `app.exit()`.
 */
function switchTo(folder: string): Promise<void> {
  return switchProject(folder, {
    userData: app.getPath('userData'),
    env: process.env,
    relaunch: () => {
      if (e2e()) {
        const g = globalThis as { __renderRiffProjectSwitches?: string[] };
        (g.__renderRiffProjectSwitches ??= []).push(folder);
        return;
      }
      gate.relaunching = true;
      relaunchViaQuit({ relaunch: () => app.relaunch(), quit: quitForSwitch });
    },
  });
}

export function setProjectRoot(folder: string): Promise<void> {
  return runGatedSwitch(gate, () => switchTo(folder));
}

/** The sample project folder New Project copies (dev: repo sketches/, packaged: Resources). */
export function sampleDir(): string {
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
export async function importableWork(): Promise<UserWork> {
  const { root, source } = resolveOnce();
  const sample = sampleDir();
  const modes = userWorkModes({
    source,
    packaged: app.isPackaged,
    rootIsSample: resolve(root) === resolve(sample),
  });
  for (const mode of modes) {
    const work = await findUserWork({ root, sampleDir: sample, mode }).catch(() => null);
    if (work !== null) return work;
  }
  return { files: [], bytes: 0, capped: null };
}

export async function importOffer() {
  return summarizeUserWork(await importableWork());
}

/**
 * File > New Project: create `target` from the sample project, optionally copy the current work on
 * top of it (PJ04; the old root is only read), then switch to it. RV01: a failure after the create
 * (the import copy, the switch) removes what the create made, so a retry is not blocked by a
 * non-empty folder.
 */
export function newProjectAt(target: string, importWork = false): Promise<void> {
  return runGatedSwitch(gate, async () => {
    const files = importWork ? (await importableWork()).files : [];
    const made = await createProjectFromSample(sampleDir(), target);
    try {
      if (files.length > 0) {
        made.entries.push(...files.map((f) => f.split('/')[0]!)); // undone with the rest
        await copyUserWork(resolveOnce().root, target, files);
      }
      await switchTo(target);
    } catch (e) {
      await removeCreatedProject(made).catch(() => {});
      throw e;
    }
  });
}

/**
 * "Open the sample project": dev = the repo's sketches/ itself; packaged = a copy of the shipped
 * sample in `<userData>/sample-project`, made once (the user edits their copy, never the bundle).
 */
export function openSampleProject(): Promise<void> {
  return runGatedSwitch(gate, async () => {
    if (!app.isPackaged) return switchTo(sampleDir());
    const copy = join(app.getPath('userData'), 'sample-project');
    if (!statSync(copy, { throwIfNoEntry: false }))
      await createProjectFromSample(sampleDir(), copy, 'Sample');
    return switchTo(copy);
  });
}
