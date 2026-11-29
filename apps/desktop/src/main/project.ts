/**
 * The project of this app run (PJ01, decision 0016), Electron side: `projectRoot()` is the ONE
 * folder every project-file IPC is rooted at (sketch files + LUT list: sketch-files-ipc.ts, scene
 * files: scene-ipc.ts, the per-project layout hook: ui-layout-ipc.ts). Resolved once (switching
 * relaunches the app), see project-root.ts for the order. App data (layout, MIDI, last-good,
 * placement, Play settings, recordings, projects.json) stays in userData.
 */
import { app } from 'electron';
import { statSync } from 'node:fs';
import { ensureProjectFile, resolveProjectRoot, switchProject } from './project-root';
import { projectsPath, readProjectsSync } from './projects-file';

let resolved: string | null = null;

export function projectRoot(): string {
  if (resolved === null) {
    const userData = app.getPath('userData');
    resolved = resolveProjectRoot({
      packaged: app.isPackaged,
      userData,
      appPath: app.getAppPath(),
      env: process.env,
      last: readProjectsSync(projectsPath(userData)).last,
      isDir: (p) => statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false,
    }).root;
  }
  return resolved;
}

/** At start: write project.json into a project folder that has none (name = folder name). */
export function openProjectAtStart(): Promise<void> {
  const root = projectRoot();
  return ensureProjectFile(root).then(
    () => undefined,
    (e: unknown) => console.log(`[project] could not open ${root}: ${String(e)}`),
  );
}

/**
 * Switch to the project in `folder` (PJ02's File > Open / Open Recent call this): records it in
 * `<userData>/projects.json` and relaunches the app, which then opens it. Rejects (no relaunch)
 * when the folder does not exist.
 */
export function setProjectRoot(folder: string): Promise<void> {
  return switchProject(folder, {
    userData: app.getPath('userData'),
    env: process.env,
    relaunch: () => {
      app.relaunch();
      app.exit(0);
    },
  });
}
