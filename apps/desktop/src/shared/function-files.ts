/**
 * PB07 (decision 0016 Q130): which file each fixed editable function (the
 * field's `fieldUpdate`, the post `grade` / `fullpass`) uses, stored per
 * project in `project.json` as `settings.functionFiles`: `{ "<function id>": "<sketch>/<file>" }`.
 * A function without an entry uses its built-in default path, so an older project (no entry, no
 * key) behaves exactly as before; a Rename of such a file in the Project panel writes the new path
 * here (main, with the rename), so the function keeps using the renamed file after a restart and
 * the default text is not written under the old name again. The key lives in the project settings
 * (the envelope version stays 1: a build that does not know the key keeps it as it is).
 * Plain data + functions; no fs (main/project-function-files.ts reads and writes the file).
 */
import { isSketchFilePath, renamedPath, type RenamedItem } from './project-rename-refs';

export const FUNCTION_FILES_KEY = 'functionFiles';
/** More entries than there are fixed functions never occurs; the cap bounds a hand-edited file. */
export const MAX_FUNCTION_FILES = 64;

/** function id -> `<sketch>/<file>` */
export type FunctionFiles = Record<string, string>;

const FUNCTION_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

/**
 * Families whose file is their identity (function-table.ts `fileIsIdentity`): never mapped. `post.` is
 * one too, but for the chain's own slots.
 */
const FILE_ID_PREFIXES = ['sdf.', 'material.', 'vfxModule.', 'post.'];
const MAPPED_POST_IDS = ['post.grade', 'post.fullpass'];
const isFileId = (id: string) =>
  FILE_ID_PREFIXES.some((p) => id.startsWith(p)) && !MAPPED_POST_IDS.includes(id);

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The valid entries of a raw value (an entry with a bad id or a path the sketch IPC would not
 * load is dropped: that function uses its default path; the rest still apply). Not an object = {}.
 */
export function sanitizeFunctionFiles(raw: unknown): FunctionFiles {
  const out: FunctionFiles = {};
  if (!isPlainObject(raw)) return out;
  for (const [id, path] of Object.entries(raw)) {
    if (Object.keys(out).length >= MAX_FUNCTION_FILES) break;
    // the SDF map / material / VFX module functions: their file is their identity (G2a-2: an old project's
    // `vfx.<lane>.update` entry names a function that no longer exists; it is kept as it is and unused)
    if (!FUNCTION_ID_RE.test(id) || isFileId(id)) continue;
    if (typeof path !== 'string' || !isSketchFilePath(path) || !path.endsWith('.glsl')) continue;
    out[id] = path;
  }
  return out;
}

/** The function file map of a project's settings (`{}` = every default). */
export const functionFilesOf = (settings: Record<string, unknown>): FunctionFiles =>
  sanitizeFunctionFiles(settings[FUNCTION_FILES_KEY]);

/** `settings` with the map replaced (an empty map removes the key; other keys are kept). */
export function withFunctionFiles(
  settings: Record<string, unknown>,
  files: FunctionFiles,
): Record<string, unknown> {
  const rest = { ...settings };
  delete rest[FUNCTION_FILES_KEY];
  return Object.keys(files).length === 0 ? rest : { ...rest, [FUNCTION_FILES_KEY]: files };
}

/**
 * The map after `item` was renamed. `current` = the path each fixed function uses now (default or
 * mapped: the editor knows the defaults, main does not), `stored` = the map in project.json.
 * Every function whose path is the item or inside it gets an entry with the new path; the others
 * keep what `stored` says. Returns the new map and the ids that moved.
 */
export function renameFunctionFiles(
  current: FunctionFiles,
  stored: FunctionFiles,
  item: RenamedItem,
): { files: FunctionFiles; moved: string[] } {
  const files: FunctionFiles = { ...stored };
  const moved: string[] = [];
  for (const [id, path] of Object.entries(current)) {
    const to = renamedPath(path, item);
    if (to === null) continue;
    files[id] = to;
    moved.push(id);
  }
  return { files: sanitizeFunctionFiles(files), moved };
}
