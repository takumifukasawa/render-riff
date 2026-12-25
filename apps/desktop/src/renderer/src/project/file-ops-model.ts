/**
 * The Project panel's file operations (PB02, decision 0016 Q124), the pure part: the context menu
 * entries for what was right-clicked (an item, a tree folder, the empty contents area), which apply
 * there (an entry that does not apply is disabled with its reason, never hidden), where New Folder /
 * New Shader create, what a Rename / Delete is refused for (the open scene, the folder holding it,
 * project.json), and who references a file (the open scene's SDF objects and Post Process
 * Volumes, the editable functions = lanes / field / post / material files; PF01: plus every other
 * saved scene, scanned by main) so a Rename / Delete warns first, saying what really happens.
 * References are NOT rewritten (Q124: decided later). The writes are main's
 * (main/project-files.ts, reached through `window.api.project.files`). Vitest: file-ops-model.test.ts.
 */
import {
  MATERIALS_DIR,
  POST_LUT_PATH_ID,
  findByPrimary,
  primaryData,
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
  type ProjectRefsResult,
} from '../../../shared/project-files';
import {
  materialShaderOfPath,
  postShaderOfPath,
  type RenameRefsReport,
} from '../../../shared/project-rename-refs';
import { DEFAULT_MATERIAL_PATH, meshMaterialRefs } from '../../../shared/project-material-refs';
import type { ProjectTreeEntry } from '../../../shared/project-tree';
import type { Platform } from '../commands/chord';
import type { EditableFunction } from '../editor/functions/registry';
import { dragPayloadOf, placePlan } from './project-drop';
import { RECORDINGS_FOLDER, SCENE_SUFFIX, type ProjectItem } from './project-model';

/** PF03 (completeness F8): scenes live in `scenes/<name>.scene.json` (the scene IPC's shape). */
export const SCENES_FOLDER = 'scenes';

/** The target is the project folder `folder`, its contents area or an item in it. */
function inFolder(target: MenuTarget, folder: string): boolean {
  if (target.kind === 'folder') return target.folder === folder;
  const it = target.item;
  return it.folder === folder || (it.kind === 'dir' && it.path === folder);
}

/** PF03 F8: whether "New Scene" applies here. */
export const sceneFolderTarget = (target: MenuTarget): boolean => inFolder(target, SCENES_FOLDER);

/** M4R: how much of a file name the rename field selects: not the ending that says what it is. */
export function nameStemLength(name: string): number {
  const kind = /\.(scene|material|post|vfx)\.json$/i.exec(name);
  const end = kind ? kind.index : name.lastIndexOf('.');
  return end > 0 ? end : name.length;
}

/** PF03 (completeness F7): why "Place in Scene" does not apply (null = it does). */
export function placeReason(target: MenuTarget): string | null {
  const p = target.kind === 'item' ? dragPayloadOf(target.item) : null;
  if (!p) return 'right-click an SDF map or a LUT to place it in the scene';
  const plan = placePlan(p);
  return plan.ok ? null : plan.reason;
}

/** What the menu was opened on. `folder`: a tree folder, or the contents area of that folder. */
export type MenuTarget =
  | { kind: 'item'; item: ProjectItem }
  | { kind: 'folder'; folder: string; from: 'tree' | 'contents' };

export type FileMenuAction =
  | 'new-folder'
  | 'new-shader'
  | 'new-material'
  | 'new-scene'
  | 'place'
  | 'rename'
  | 'delete'
  | 'reveal'
  | 'copy-path'
  | 'copy-absolute-path';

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
    entry(
      'new-material',
      'New Material',
      newIn === null
        ? newReason
        : inFolder(target, MATERIALS_DIR)
          ? undefined
          : 'materials are created in materials/ (right-click the materials folder)',
    ),
    entry(
      'new-scene',
      'New Scene',
      sceneFolderTarget(target)
        ? undefined
        : 'scenes are created in scenes/ (right-click the scenes folder)',
    ),
    entry('place', 'Place in Scene', placeReason(target) ?? undefined, { separated: true }),
    entry('rename', 'Rename', editReason, { shortcut: 'F2', separated: true }),
    entry('delete', 'Delete', editReason),
    entry('reveal', revealLabel(ctx.platform, ctx.isWindows), undefined, { separated: true }),
    entry('copy-path', 'Copy Path', relReason),
    entry('copy-absolute-path', 'Copy Absolute Path', undefined),
  ];
}

/** A file something in the open scene / the function set points at, and what does. */
export type FileRef = {
  path: string;
  by: string;
  /** PB06: the file of an editable function (it follows a rename for the session only). */
  function?: true;
  /** M2d: used without being named (the `default` material): it cannot follow a rename. */
  implicit?: true;
};

/** The open scene's file references: SDF objects' map files, Post Process Volumes' LUT files, materials. */
export function sceneFileRefs(layers: readonly Scene[], registry: SceneRegistry): FileRef[] {
  const out: FileRef[] = [];
  for (const scene of layers) {
    for (const { entity, data } of findByPrimary(scene, 'sdf'))
      if (typeof data.map === 'string')
        out.push({ path: `sdf/${data.map}`, by: `SDF object "${entity.name}"` });
    for (const v of postVolumes(scene, registry)) {
      const lut = postFieldRaw(primaryData(v) ?? {}, POST_LUT_PATH_ID);
      if (typeof lut === 'string' && lut !== '')
        out.push({ path: lut, by: `Post Process Volume "${v.name}"` });
    }
    out.push(...meshMaterialRefs(scene));
  }
  return out;
}

/** The editable functions' files (lanes, field, post, material; SDF maps come from the scene). */
export function functionFileRefs(
  functions: readonly Pick<EditableFunction, 'id' | 'label' | 'sketch' | 'file'>[],
): FileRef[] {
  return functions
    .filter((f) => !f.id.startsWith('sdf.'))
    .map((f) => ({ path: `${f.sketch}/${f.file}`, by: `${f.label} (function)`, function: true }));
}

/** Who references `path` (a folder: anything inside it), each named once, in order. */
export function referencesTo(path: string, refs: readonly FileRef[]): string[] {
  const by = refs.filter((r) => isWithin(r.path, path)).map((r) => r.by);
  return [...new Set(by)];
}

/**
 * PF01 (review spec F1): the references a Rename / Delete warns about: `local` (the open scene in
 * memory, with unsaved edits, and the editable functions) plus main's scan of the saved scenes
 * (`scanned`), leaving out the open scene's saved file (stale: `local` has it). `incomplete` says
 * why the check is partial (`scanned` null = the scan failed).
 */
export function mergeFileRefs(
  local: readonly FileRef[],
  scanned: ProjectRefsResult | null,
  openScene: string | null,
): { refs: FileRef[]; incomplete: string | null } {
  if (scanned === null)
    return { refs: [...local], incomplete: 'the saved scenes could not be checked' };
  const open = openScene?.toLowerCase() ?? null;
  const others = scanned.refs
    .filter((r) => r.scene.toLowerCase() !== open)
    .map((r) => ({ path: r.path, by: r.by, ...(r.implicit ? { implicit: r.implicit } : {}) }));
  return { refs: [...local, ...others], incomplete: scanned.incomplete };
}

/**
 * PF01 (review completeness F1): what really happens to the referenced files under `path` once
 * the item is moved to the trash (a Rename follows its references instead, PB06): a shader
 * (`.glsl`: SDF maps, lanes) is written again under the old name with the default text the next
 * time it is loaded (sketch-files' fallback), so the code in the trash goes unused; anything else
 * (a LUT, the shader of a post pass or a material, a post file) is simply missing.
 */
function consequence(path: string, refs: readonly FileRef[]): string {
  const files = [...new Set(refs.filter((r) => isWithin(r.path, path)).map((r) => r.path))];
  const again = (f: string) =>
    f.toLowerCase().endsWith('.glsl') &&
    postShaderOfPath(f) === null &&
    materialShaderOfPath(f) === null;
  const glsl = files.filter(again);
  const other = files.filter((f) => !again(f));
  const one = (list: string[]) => list.length === 1;
  const parts: string[] = [];
  if (glsl.length > 0)
    parts.push(
      `${glsl.join(', ')} ${one(glsl) ? 'is' : 'are'} created again with the default text the ` +
        `next time ${one(glsl) ? 'it is' : 'they are'} loaded (the code in the trash is not used)`,
    );
  if (other.length > 0) parts.push(`${other.join(', ')} will be missing`);
  return `References are not updated: ${parts.join('; ')}.`;
}

const partial = (incomplete: string | null) =>
  incomplete === null ? '' : ` Not every scene could be checked (${incomplete}).`;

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

/**
 * PB06 / PB07 (Q124 rewrite, Q130): the question asked before a Rename, or null when the rename
 * can simply run (references are rewritten and the editable functions' files follow, persisted in
 * project.json: that is reported afterwards, not asked). Asked only when something is NOT
 * certain: a scene that could not be read (`incomplete`) may still use the old name. The question
 * names the references it updates.
 * M2d: also asked when the rename takes the name `default` from a material or gives it (`to`): the
 * meshes that name no material then look different, and no reference could follow.
 */
export function renameWarning(
  path: string,
  refs: readonly FileRef[],
  incomplete: string | null = null,
  to: string = path,
): string | null {
  const parts: string[] = [];
  const plain = [...new Set(refs.filter((r) => r.implicit === true).map((r) => r.by))];
  if (plain.length > 0 && to !== path && [path, to].includes(DEFAULT_MATERIAL_PATH))
    parts.push(
      path === DEFAULT_MATERIAL_PATH
        ? `${plain.join(', ')} uses ${path} because of its name and will have the built-in look.`
        : `${plain.join(', ')} will be drawn with it: ${to} is the material of the meshes that name none.`,
    );
  if (incomplete === null) return parts.length > 0 ? parts.join(' ') : null;
  const by = referencesTo(
    path,
    refs.filter((r) => r.function !== true && r.implicit !== true),
  );
  if (by.length > 0)
    parts.push(
      `${by.length} reference${by.length === 1 ? '' : 's'} to ${path} will be updated: ${by.join(', ')}.`,
    );
  parts.push(
    `Not every scene could be checked (${incomplete}): a scene that was not read keeps the old name.`,
  );
  return parts.join(' ');
}

/** G5P4: what a Rename did to the editor's timelines (project/rename-timelines.ts). */
export type TimelineRename = { updated: { name: string; count: number }[]; problems: string[] };

/** What a finished Rename did, for the panel's status line (`status`) and error line (`problems`). */
export function renameOutcome(i: {
  from: string;
  to: string;
  /** References rewritten in the open scene. */
  openCount: number;
  /** Why the open scene could not follow, or null. */
  openProblem: string | null;
  /** Main's report on the saved scenes (null = the call returned none). */
  refs: RenameRefsReport | null;
  /** The scene the editor has open. */
  sceneName: string | null;
  /** G5P4: the timelines whose tracks follow a renamed post file, and those that could not. */
  timelines?: TimelineRename;
}): { status: string; problems: string[] } {
  const r = i.refs;
  const updated = r?.updated.map((u) => u.scene) ?? [];
  const isPath = (name: string) => name.includes('/'); // an effect / post file, else a scene
  const midi = r?.midi?.problem === null ? r.midi.slots.map((s) => s + 1) : [];
  const remote = r?.remote?.ids ?? [];
  const timelines = i.timelines?.updated ?? [];
  const group = (one: string, list: readonly (string | number)[]) =>
    list.length === 0 ? [] : [`${one}${list.length === 1 ? '' : 's'} ${list.join(', ')}`];
  const where = [
    ...group('scene', [
      ...(i.openCount > 0 && i.sceneName !== null ? [i.sceneName] : []),
      ...updated.filter((n) => !isPath(n)),
    ]),
    ...updated.filter(isPath),
    ...group('MIDI slot', midi),
    ...(remote.length > 0 ? ['remote.json'] : []),
    ...group(
      'timeline',
      timelines.map((t) => t.name),
    ),
  ];
  const sum = (list: readonly { count: number }[]) => list.reduce((n, u) => n + u.count, 0);
  const total = i.openCount + sum(r?.updated ?? []) + midi.length + remote.length + sum(timelines);
  const status =
    total === 0
      ? `Renamed ${i.from} to ${i.to}`
      : `Renamed ${i.from} to ${i.to}: ${total} reference${total === 1 ? '' : 's'} updated (${where.join('; ')})`;
  const problems: string[] = [];
  if (i.openProblem !== null)
    problems.push(
      `The open scene was not updated (${i.openProblem}): it still uses ${i.from}, which was renamed to ${i.to}.`,
    );
  for (const f of r?.failed ?? [])
    problems.push(
      `${isPath(f.scene) ? f.scene : `scenes/${f.scene}.scene.json`} was not updated (${f.reason}): it still uses ${i.from}, which was renamed to ${i.to}.`,
    );
  const sceneLc = i.sceneName?.toLowerCase();
  for (const n of r?.openReferrers ?? [])
    if (n.toLowerCase() !== sceneLc)
      problems.push(
        `scene "${n}" uses ${i.from} but is not the scene this editor has open: it was not updated.`,
      );
  if (r?.midi?.problem)
    problems.push(
      `The MIDI slots on the params of ${i.from} could not be moved to the new name (${r.midi.problem}): assign them again.`,
    );
  if (r?.remote?.problem)
    problems.push(
      `remote.json was not checked (${r.remote.problem}): an iPhone remote control or preset on the params of ${i.from} keeps the old name.`,
    );
  problems.push(...(i.timelines?.problems ?? []));
  if (r?.functionFiles.problem)
    problems.push(
      `The project's function file map could not be written (${r.functionFiles.problem}): the renamed function file follows the new name for this session only.`,
    );
  if (r?.notChecked)
    problems.push(
      `Not every scene could be checked (${r.notChecked}): one that was not read keeps the old name.`,
    );
  return { status, problems };
}

/** The delete question: asked for a folder, several items, or a referenced file (else null). */
export function deleteQuestion(
  items: readonly { path: string; dir: boolean }[],
  refs: readonly FileRef[],
  incomplete: string | null = null,
): string | null {
  const by = [...new Set(items.flatMap((i) => referencesTo(i.path, refs)))];
  const what =
    items.length === 1
      ? `${items[0]!.path}${items[0]!.dir ? ' and everything in it' : ''}`
      : `${items.length} items`;
  if (items.length === 1 && !items[0]!.dir && by.length === 0 && incomplete === null) return null;
  const effects = items
    .filter((i) => referencesTo(i.path, refs).length > 0)
    .map((i) => consequence(i.path, refs));
  const used =
    by.length > 0
      ? ` ${by.join(', ')} ${by.length === 1 ? 'uses' : 'use'} it. ${[...new Set(effects)].join(' ')}`
      : '';
  return `Move ${what} to the trash?${used}${partial(incomplete)}`;
}

/** A Code tab (editable function) whose file a Rename / Delete takes away, and what happened. */
export type GoneFunctionFile = { id: string; label: string; note: string };

/**
 * PF01 (review completeness F1): the editable functions whose file is `path` or inside it, after
 * it was renamed to `to` (null = moved to the trash). Their Code tab is marked so its next Save
 * says so instead of silently writing the old path back.
 */
export function goneFunctionFiles(
  path: string,
  to: string | null,
  functions: readonly Pick<EditableFunction, 'id' | 'label' | 'sketch' | 'file'>[],
): GoneFunctionFile[] {
  const out: GoneFunctionFile[] = [];
  for (const f of functions) {
    const file = `${f.sketch}/${f.file}`;
    if (!isWithin(file, path)) continue;
    const note =
      to === null
        ? `${file} was moved to the trash`
        : `${file} was renamed to ${to}${file.slice(path.length)}`;
    out.push({ id: f.id, label: f.label, note });
  }
  return out;
}
