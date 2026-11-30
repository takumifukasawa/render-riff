/**
 * The Project panel's file operations (PB02, decision 0016 Q124), the pure part: the context menu
 * entries for what was right-clicked (an item, a tree folder, the empty contents area), which apply
 * there (an entry that does not apply is disabled with its reason, never hidden), where New Folder /
 * New Shader create, what a Rename / Delete is refused for (the open scene, the folder holding it,
 * project.json), and who references a file (the open scene's SDF objects and Post Process
 * Volumes, the editable functions = lanes / field / post / material files) so a Rename warns first.
 * References are NOT rewritten (Q124: decided later). The writes are main's
 * (main/project-files.ts, reached through `window.api.project.files`). Vitest: file-ops-model.test.ts.
 */
import {
  POST_LUT_PATH_ID,
  findByActor,
  postFieldRaw,
  postVolumes,
  type Scene,
  type SceneRegistry,
} from '@render-riff/scene';
import {
  PROTECTED_PROJECT_FILE,
  isProjectFilePath,
  isWithin,
  joinPath,
  nameProblem,
  parentPath,
  type ProjectFileTarget,
} from '../../../shared/project-files';
import type { ProjectTreeEntry } from '../../../shared/project-tree';
import type { Platform } from '../commands/chord';
import type { EditableFunction } from '../editor/functions/registry';
import { RECORDINGS_FOLDER, SCENE_SUFFIX, type ProjectItem } from './project-model';

/** What the menu was opened on. `folder`: a tree folder, or the contents area of that folder. */
export type MenuTarget =
  | { kind: 'item'; item: ProjectItem }
  | { kind: 'folder'; folder: string; from: 'tree' | 'contents' };

export type FileMenuAction =
  'new-folder' | 'new-shader' | 'rename' | 'delete' | 'reveal' | 'copy-path' | 'copy-absolute-path';

export type FileMenuEntry = {
  action: FileMenuAction;
  label: string;
  enabled: boolean;
  /** Why it is disabled (the entry's tooltip). */
  reason?: string;
  /** Shown on the right (F2 for Rename). */
  shortcut?: string;
  /** A separator above this entry. */
  separated?: boolean;
};

export const revealLabel = (platform: Platform, isWindows: boolean): string =>
  platform === 'mac' ? 'Reveal in Finder' : isWindows ? 'Show in Explorer' : 'Show in Folder';

const RECORDINGS_REASON =
  'recordings live in the app data, not the project (Reveal / Copy Path only)';

/** The open scene's file (`scenes/<name>.scene.json`), or null. */
export const openSceneFile = (sceneName: string | null): string | null =>
  sceneName === null ? null : `scenes/${sceneName}${SCENE_SUFFIX}`;

/** Why the item at `path` may not be renamed / moved to the trash (null = it may). */
export function protectedReason(path: string, sceneName: string | null): string | null {
  if (path === '') return 'the project folder itself';
  // PF01: ignoring case (macOS / Windows disks are case-insensitive; main checks the same way)
  if (isProjectFilePath(path)) return 'the project file (project.json) stays as it is';
  const scene = openSceneFile(sceneName)?.toLowerCase() ?? null;
  const p = path.toLowerCase();
  if (scene !== null && p === scene) return 'the scene open in the editor';
  if (scene !== null && isWithin(scene, p)) return 'it holds the scene open in the editor';
  return null;
}

/** The project-relative path the target stands for (`''` = the root), null for app recordings. */
function projectPathOf(target: MenuTarget): string | null {
  if (target.kind === 'item')
    return target.item.folder === RECORDINGS_FOLDER ? null : target.item.path;
  return target.folder === RECORDINGS_FOLDER ? null : target.folder;
}

/** Where New Folder / New Shader create (null = not here). An item: next to it. */
export function newItemFolder(target: MenuTarget): string | null {
  const folder = target.kind === 'item' ? target.item.folder : target.folder;
  return folder === RECORDINGS_FOLDER ? null : folder;
}

/** What Rename / Delete act on (null = nothing here: the empty contents area). */
export function editablePath(target: MenuTarget): string | null {
  if (target.kind === 'folder' && target.from === 'contents') return null;
  return projectPathOf(target);
}

/** The Reveal / Copy Path target of main's IPC. */
export function fileTarget(target: MenuTarget): ProjectFileTarget {
  if (target.kind === 'item' && target.item.folder === RECORDINGS_FOLDER)
    return { scope: 'recordings', file: target.item.recordingFile ?? target.item.name };
  const path = projectPathOf(target);
  return path === null ? { scope: 'recordings' } : { scope: 'project', path };
}

export function fileMenuEntries(
  target: MenuTarget,
  ctx: { sceneName: string | null; platform: Platform; isWindows: boolean },
): FileMenuEntry[] {
  const recordings = projectPathOf(target) === null;
  const newIn = newItemFolder(target);
  const newReason = recordings ? RECORDINGS_REASON : undefined;
  const editPath = editablePath(target);
  const editReason = recordings
    ? RECORDINGS_REASON
    : editPath === null
      ? 'right-click an item or a folder to rename or delete it'
      : (protectedReason(editPath, ctx.sceneName) ?? undefined);
  const ft = fileTarget(target);
  const relReason =
    ft.scope === 'project' && ft.path === ''
      ? 'the project folder has no project-relative path'
      : ft.scope === 'recordings' && ft.file === undefined
        ? 'the recordings folder is not in the project'
        : undefined;
  const entry = (
    action: FileMenuAction,
    label: string,
    reason: string | undefined,
    extra: Partial<FileMenuEntry> = {},
  ): FileMenuEntry => ({
    action,
    label,
    enabled: reason === undefined,
    ...(reason !== undefined ? { reason } : {}),
    ...extra,
  });
  return [
    entry('new-folder', 'New Folder', newIn === null ? newReason : undefined),
    entry('new-shader', 'New Shader', newIn === null ? newReason : undefined),
    entry('rename', 'Rename', editReason, { shortcut: 'F2', separated: true }),
    entry('delete', 'Delete', editReason),
    entry('reveal', revealLabel(ctx.platform, ctx.isWindows), undefined, { separated: true }),
    entry('copy-path', 'Copy Path', relReason),
    entry('copy-absolute-path', 'Copy Absolute Path', undefined),
  ];
}

/** A file something in the open scene / the function set points at, and what does. */
export type FileRef = { path: string; by: string };

/** The open scene's file references: SDF objects' map files, Post Process Volumes' LUT files. */
export function sceneFileRefs(layers: readonly Scene[], registry: SceneRegistry): FileRef[] {
  const out: FileRef[] = [];
  for (const scene of layers) {
    for (const { entity, data } of findByActor(scene, 'sdf'))
      if (typeof data.map === 'string')
        out.push({ path: `sdf/${data.map}`, by: `SDF object "${entity.name}"` });
    for (const v of postVolumes(scene, registry)) {
      const lut = postFieldRaw(v.actor.data, POST_LUT_PATH_ID);
      if (typeof lut === 'string' && lut !== '')
        out.push({ path: lut, by: `Post Process Volume "${v.name}"` });
    }
  }
  return out;
}

/** The editable functions' files (lanes, field, post, material; SDF maps come from the scene). */
export function functionFileRefs(
  functions: readonly Pick<EditableFunction, 'id' | 'label' | 'sketch' | 'file'>[],
): FileRef[] {
  return functions
    .filter((f) => !f.id.startsWith('sdf.'))
    .map((f) => ({ path: `${f.sketch}/${f.file}`, by: `${f.label} (function)` }));
}

/** Who references `path` (a folder: anything inside it), each named once, in order. */
export function referencesTo(path: string, refs: readonly FileRef[]): string[] {
  const by = refs.filter((r) => isWithin(r.path, path)).map((r) => r.by);
  return [...new Set(by)];
}

/** Why `name` cannot be the new name of the item at `path` (null = it can; main checks again). */
export function renameProblem(
  path: string,
  name: string,
  entries: readonly ProjectTreeEntry[],
): string | null {
  const problem = nameProblem(name);
  if (problem) return problem;
  const parent = parentPath(path);
  const to = joinPath(parent, name);
  if (to === path || to.toLowerCase() === path.toLowerCase()) return null;
  if (to.toLowerCase() === PROTECTED_PROJECT_FILE) return `"${name}" is the project file's name`;
  const lower = to.toLowerCase();
  if (entries.some((e) => e.path.toLowerCase() === lower))
    return `"${name}" already exists in ${parent === '' ? 'the project folder' : parent}`;
  return null;
}

/** The rename warning ("one confirm naming what references it"), or null when nothing does. */
export function renameWarning(path: string, refs: readonly FileRef[]): string | null {
  const by = referencesTo(path, refs);
  if (by.length === 0) return null;
  return `${by.join(', ')} ${by.length === 1 ? 'uses' : 'use'} ${path}. Renaming does not update the reference, so it will point at a missing file.`;
}

/** The delete question: asked for a folder, several items, or a referenced file (else null). */
export function deleteQuestion(
  items: readonly { path: string; dir: boolean }[],
  refs: readonly FileRef[],
): string | null {
  const by = [...new Set(items.flatMap((i) => referencesTo(i.path, refs)))];
  const what =
    items.length === 1
      ? `${items[0]!.path}${items[0]!.dir ? ' and everything in it' : ''}`
      : `${items.length} items`;
  if (items.length === 1 && !items[0]!.dir && by.length === 0) return null;
  const used = by.length > 0 ? ` ${by.join(', ')} ${by.length === 1 ? 'uses' : 'use'} it.` : '';
  return `Move ${what} to the trash?${used}`;
}
