/**
 * Opening and switching projects (PJ02, decision 0016): the vocabulary main (File menu, IPC) and
 * the editor (commands, first-start picker) share. Switching relaunches the app (main/project.ts
 * `setProjectRoot`), so everything here ends in "main records the folder and relaunches".
 * Plain data + functions.
 */

/** The commands the File menu / palette / keys run in the editor (renderer/src/projects/). */
export const PROJECT_COMMANDS = {
  new: 'project.new',
  open: 'project.open',
  openRecent: 'project.openRecent',
} as const;

export type ProjectCommandId = (typeof PROJECT_COMMANDS)[keyof typeof PROJECT_COMMANDS];

/**
 * PF02 F8: File > New Scene... / Open Scene... run these editor commands (renderer/src/scene/
 * scene-commands.ts) over the same menu channel; without an argument the editor opens the palette
 * on them (pick the scene / type the name).
 */
export const SCENE_MENU_COMMANDS = { open: 'scene.open', new: 'scene.new' } as const;

export type SceneMenuCommandId = (typeof SCENE_MENU_COMMANDS)[keyof typeof SCENE_MENU_COMMANDS];

/**
 * F6-8: File > Export Web Player... runs this editor command (renderer/src/export/
 * export-commands.ts) over the same menu channel.
 */
export const EXPORT_MENU_COMMAND = 'export.webPlayer';

/** Chords of the commands (Mod = Cmd on macOS, Ctrl elsewhere); keymap.test.ts checks clashes. */
export const PROJECT_KEYS = {
  new: 'Mod+Shift+N',
  open: 'Mod+O',
} as const;

/** main -> editor (File menu click): which command to run. */
export type ProjectMenuRequest = {
  command: ProjectCommandId | SceneMenuCommandId | typeof EXPORT_MENU_COMMAND;
  path?: string;
};

export function isProjectMenuRequest(v: unknown): v is ProjectMenuRequest {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  const ids: readonly unknown[] = [
    ...Object.values(PROJECT_COMMANDS),
    ...Object.values(SCENE_MENU_COMMANDS),
    EXPORT_MENU_COMMAND,
  ];
  if (!ids.includes(o['command'])) return false;
  if (o['command'] === PROJECT_COMMANDS.openRecent)
    return typeof o['path'] === 'string' && o['path'] !== '';
  return o['path'] === undefined;
}

/** One entry of the recent list as the menu / picker show it. */
export type RecentProject = {
  /** Absolute project folder. */
  path: string;
  /** project.json's name, else the folder name. */
  name: string;
  /** The folder still exists (a missing one is greyed and can be removed). */
  exists: boolean;
};

/** RV01: the most entries a pushed recent list may have (projects.json keeps far fewer). */
const MAX_RECENT_PUSH = 64;

/** RV01: a recent list as main pushes it (`project:recent-changed`), checked in the preload. */
export function isRecentProjectList(v: unknown): v is RecentProject[] {
  return (
    Array.isArray(v) &&
    v.length <= MAX_RECENT_PUSH &&
    v.every(
      (r: unknown) =>
        typeof r === 'object' &&
        r !== null &&
        typeof (r as RecentProject).path === 'string' &&
        typeof (r as RecentProject).name === 'string' &&
        typeof (r as RecentProject).exists === 'boolean',
    )
  );
}

/** Something main did to the project when it opened it, for the Console. */
export type ProjectNote = { level: 'info' | 'error'; message: string };

/** The project this app run opened. */
export type ProjectInfo = {
  name: string;
  root: string;
  /** Show the first-start picker (packaged with no recorded project, or forced for tests). */
  showPicker: boolean;
  /** What the open changed in the project (M2c: surface-migration.ts); absent = nothing. */
  notes?: ProjectNote[];
};

/** What `project.choose` asks the native dialog for. */
export type ProjectChoice = 'new' | 'open';

/** What the in-app folder browser is opened for (F6-8: `export` = the web player export folder). */
export type FolderPickKind = ProjectChoice | 'export';

/**
 * What `project.switchTo` does: `new` creates the folder from the sample project, `open` opens an
 * existing folder, `sample` opens the sample project (dev: the repo's sketches/, packaged: a copy
 * in userData made once). All three then record the project and relaunch.
 */
export type ProjectSwitch =
  | { kind: 'new'; path: string; importWork?: boolean }
  | { kind: 'open'; path: string }
  | { kind: 'sample' };

/**
 * PJ04: what `project.chooseImport` answers. `cancel` = the user backed out of New Project; else
 * whether the current work is copied into the new project (`{ import: false }` also when nothing
 * was offered: the current folder is a recorded project, or holds no work beyond the sample).
 */
export type ProjectImportAnswer = 'cancel' | { import: boolean };

/**
 * UI04: what `project.chooseImport` answers now that the question is asked in the editor (an in-app
 * dialog, decision 0017): `none` = nothing to offer (no dialog), `hook` = an e2e build answered it,
 * `ask` = show the question with these counts.
 */
export type ImportAsk =
  | { mode: 'none' }
  | { mode: 'hook'; answer: ProjectImportAnswer }
  | { mode: 'ask'; summary: ImportSummary };

/**
 * RV01: which bound of the import scan was hit (main/project-import.ts IMPORT_LIMITS): the folder
 * walk (too many entries / too deep), the file count or the total size.
 */
export type ImportCap = 'entries' | 'depth' | 'files' | 'bytes';

/** PJ04: what an import would copy, per top-level folder (root-level files under "."). */
export type ImportSummary = {
  total: number;
  folders: { folder: string; count: number }[];
  /** RV01: total size of the files (bytes). */
  bytes?: number;
  /** RV01: the scan or the import was cut short (null / absent = everything is in). */
  capped?: ImportCap | null;
};

const CAP_TEXT: Record<ImportCap, string> = {
  entries: 'the folder has too many entries to scan completely',
  depth: 'some folders are nested too deep to scan',
  files: 'only the first files are imported (file limit reached)',
  bytes: 'some files are left out (total size limit reached)',
};

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatImportSummary(s: ImportSummary): string {
  const lines = s.folders.map(
    (f) => `${f.folder === '.' ? '(project root)' : f.folder + '/'}: ${f.count}`,
  );
  if (s.bytes !== undefined) lines.push(`Total: ${s.total} files, ${formatBytes(s.bytes)}`);
  if (s.capped) lines.push(`Not everything is imported: ${CAP_TEXT[s.capped]}.`);
  return lines.join('\n');
}

export function isProjectSwitch(v: unknown): v is ProjectSwitch {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  if (o['kind'] === 'sample') return true;
  return (
    (o['kind'] === 'new' || o['kind'] === 'open') &&
    typeof o['path'] === 'string' &&
    o['path'] !== '' &&
    (o['importWork'] === undefined || (o['kind'] === 'new' && typeof o['importWork'] === 'boolean'))
  );
}

/**
 * The files / folders of the sample project that a new project starts from (the tracked part of
 * the repo's `sketches/`; the local scenes / sdf a dev run leaves there are not copied; G2a: `vfx/` holds the sample's
 * effect files and the pointcloud module file that replaced `vfx-pointcloud/update.glsl`).
 * electron-builder.yml ships the same list as the packaged sample (a test checks they agree).
 */
export const SAMPLE_PROJECT_ENTRIES = ['project.json', 'default', 'field', 'vfx'] as const;

/** The packaged app's sample project folder under `process.resourcesPath`. */
export const PACKAGED_SAMPLE_DIR = 'sample-project';
