/**
 * The in-app folder browser's vocabulary (UI04, decision 0017): what main answers when the editor
 * navigates (`project:browse-list`), creates a folder, or starts / confirms the Open / New Project
 * choice. Replaces the OS folder dialog. Plain data + functions; the file system is main's
 * (main/folder-browse.ts).
 */

/** One sub-folder of the listed folder (files are never listed). */
export type FolderEntry = {
  name: string;
  /** The folder holds a project.json (a render-riff project). */
  project: boolean;
  /** The entry is a symbolic link to a folder (shown with a mark; navigating goes to its target). */
  link: boolean;
};

export type FolderListing = {
  /** The folder listed, canonical (symbolic links resolved: navigating can never grow a path forever). */
  path: string;
  /** null at a file system root. */
  parent: string | null;
  /** Folders only, sorted by name (case-insensitive). Hidden ones only when asked for. */
  entries: FolderEntry[];
  /** The list was cut: `entries` = the folder limit, `time` = the time limit (a slow mount). */
  truncated: 'entries' | 'time' | null;
  /** The folder itself holds a project.json. */
  project: boolean;
};

export type FolderPlace = { name: string; path: string };

export type BrowseOk<T> = { ok: true } & T;
export type BrowseFail = { ok: false; reason: string };
export type BrowseResult<T> = BrowseOk<T> | BrowseFail;

/**
 * What `project.choose(kind)` answers: `hook` = an e2e build answered it (the test's path, null =
 * cancel; the folder is already recorded), `picker` = show the in-app browser at `start`.
 */
export type ChooseStart =
  { mode: 'hook'; path: string | null } | { mode: 'picker'; start: string; places: FolderPlace[] };

/** Most folders one listing returns (a folder with more is cut and marked `truncated`). */
export const MAX_LISTED_FOLDERS = 1000;
/** Most directory entries one listing reads (files count too: a folder of a million files). */
export const MAX_SCANNED_ENTRIES = 20000;
/** Longest one listing may take (ms) before it answers with what it has. */
export const LIST_TIME_LIMIT_MS = 2500;
export const MAX_FOLDER_NAME_BYTES = 255;

// eslint-disable-next-line no-control-regex
const BAD_NAME_RE = /[\u0000-\u001f\u007f<>:"/\\|?*]/;

/** null when `name` is a usable single folder name, else why not (shown under the field). */
export function folderNameProblem(name: string): string | null {
  const n = name.trim();
  if (n === '') return 'Type a name for the folder';
  if (n === '.' || n === '..') return 'That name is not allowed';
  if (BAD_NAME_RE.test(n))
    return 'A folder name cannot contain / \\ : * ? " < > | or control characters';
  if (n.endsWith('.')) return 'A folder name cannot end with a dot';
  if (new TextEncoder().encode(n).length > MAX_FOLDER_NAME_BYTES) return 'That name is too long';
  return null;
}
