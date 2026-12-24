/**
 * Project panel file operations (PB02, decision 0016 Q124), the part both sides share: the
 * payload shapes of the editor-only `project:files-*` IPC, the name rules (checked in the panel
 * for an immediate reason and again in main, which owns every write: main/project-files.ts), and
 * the result type (a refusal comes back as a reason the panel shows inline, not as a thrown error).
 * Paths are relative to the project root with `/` separators, like the tree listing.
 */
import { MAX_TREE_DEPTH } from './project-tree';

/** A file or folder of the project, or the app's recordings folder (a recording file in it). */
export type ProjectFileTarget =
  { scope: 'project'; path: string } | { scope: 'recordings'; file?: string };

export type ProjectFileResult = { ok: true; path: string } | { ok: false; reason: string };
export type ProjectTrashResult = { ok: true; paths: string[] } | { ok: false; reason: string };

/**
 * PF01 (review spec F1): a file a saved scene of the project uses (an SDF object's map, a Post
 * Process Volume's LUT), found by main's scan of every `scenes/*.scene.json`; `by` names the user
 * and its scene. `incomplete` says why not every scene was read (null = all were).
 */
export type ProjectFileRef = {
  path: string;
  by: string;
  scene: string;
  /** M2d: used without being named (the `default` material): it cannot follow a rename. */
  implicit?: true;
};
export type ProjectRefsResult = { refs: ProjectFileRef[]; incomplete: string | null };

/** The project file: never renamed, moved to the trash or overwritten from the panel. */
export const PROTECTED_PROJECT_FILE = 'project.json';
export const MAX_NAME_LENGTH = 128;
export const MAX_PATH_LENGTH = 1024;
/** Most items one Delete moves to the trash. */
export const MAX_TRASH_ITEMS = 100;

/** Default names of the New items (a number is added when taken: `new-folder-2`). */
export const NEW_FOLDER_NAME = 'new-folder';
export const NEW_SHADER_NAME = 'new-shader';
export const SHADER_EXTENSION = '.glsl';

// Windows device names (with or without an extension), refused everywhere so a project copies.
const RESERVED_RE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i;
// eslint-disable-next-line no-control-regex -- control characters are exactly what is refused
const BAD_CHARS_RE = /[<>:"|?*\u0000-\u001f\u007f]/;

/** Why `name` cannot be a file / folder name in the project (null = it can). */
export function nameProblem(name: unknown): string | null {
  if (typeof name !== 'string') return 'the name must be text';
  if (name.trim() === '') return 'the name is empty';
  if (name !== name.trim()) return 'the name may not start or end with a space';
  if (name.length > MAX_NAME_LENGTH) return `the name is too long (at most ${MAX_NAME_LENGTH})`;
  if (/[/\\]/.test(name)) return 'the name may not contain / or \\';
  if (BAD_CHARS_RE.test(name))
    return 'the name may not contain < > : " | ? * or control characters';
  if (name === '.' || name === '..') return 'the name may not be . or ..';
  if (name.startsWith('.')) return 'a name starting with "." would be hidden from the project';
  if (name.endsWith('.')) return 'the name may not end with "."';
  if (RESERVED_RE.test(name)) return `"${name.split('.')[0]}" is a reserved name on Windows`;
  if (name.toLowerCase() === 'node_modules') return '"node_modules" is hidden from the project';
  return null;
}

/** PF01: `path` is the project file, compared ignoring case (macOS / Windows disks). */
export const isProjectFilePath = (path: string): boolean =>
  path.toLowerCase() === PROTECTED_PROJECT_FILE;

/**
 * A project-relative path of an existing item: `/`-separated, no empty / `.` / `..` / dot-file
 * segment, no `\`, not absolute. `''` (the project root) only when `root` is allowed. PF01: no
 * segment Windows resolves to another name (a trailing `.` or space: `project.json.` opens
 * `project.json`) and no `:` (an NTFS alternate data stream), so a string compare against
 * project.json / the open scene cannot be bypassed. Main still resolves it through `projectPath` +
 * the realpath guard; this only rejects bad payloads early.
 */
export function isProjectRelPath(v: unknown, opts: { root?: boolean } = {}): v is string {
  if (typeof v !== 'string' || v.length > MAX_PATH_LENGTH) return false;
  if (v === '') return opts.root === true;
  if (v.includes('\\') || v.includes('\0') || v.startsWith('/') || /^[A-Za-z]:/.test(v))
    return false;
  return v
    .split('/')
    .every(
      (s) =>
        s !== '' &&
        s !== '.' &&
        s !== '..' &&
        !s.startsWith('.') &&
        !s.endsWith('.') &&
        !s.endsWith(' ') &&
        !s.includes(':'),
    );
}

export function isProjectFileTarget(v: unknown): v is ProjectFileTarget {
  if (typeof v !== 'object' || v === null) return false;
  const t = v as Record<string, unknown>;
  if (t['scope'] === 'project') return isProjectRelPath(t['path'], { root: true });
  if (t['scope'] === 'recordings')
    return (
      t['file'] === undefined || (typeof t['file'] === 'string' && nameProblem(t['file']) === null)
    );
  return false;
}

/** The parent folder of a project-relative path (`''` = the root). */
export const parentPath = (path: string): string => {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
};

export const joinPath = (folder: string, name: string): string =>
  folder === '' ? name : `${folder}/${name}`;

/** True when `path` is `folder` or inside it. */
export const isWithin = (path: string, folder: string): boolean =>
  path === folder || path.startsWith(`${folder}/`);

/**
 * `<base><ext>`, else `<base>-2<ext>`, `<base>-3<ext>`... the first one `taken` does not report
 * (compared ignoring case: macOS / Windows file systems are case-insensitive).
 */
export function uniqueName(base: string, ext: string, taken: (name: string) => boolean): string {
  for (let n = 1; ; n++) {
    const name = n === 1 ? `${base}${ext}` : `${base}-${n}${ext}`;
    if (!taken(name)) return name;
  }
}

/** Deepest new item the panel can still list (the listing stops at MAX_TREE_DEPTH). */
export function depthProblem(path: string): string | null {
  return path.split('/').length > MAX_TREE_DEPTH
    ? `too deep: the Project panel lists ${MAX_TREE_DEPTH} folder levels`
    : null;
}
