/**
 * Plain data behind the Project panel (U05, PJ03; PB01 Content Browser, decision 0016 Q120-Q121):
 * main lists the project folder (flat, bounded: shared/project-tree.ts); this builds
 * - the folder tree (folders only, honouring the collapsed folders, plus the "Recordings (app
 *   data)" virtual folder),
 * - the items of the selected folder (folders first, then files, each by name), or the search
 *   results across the whole project (name match) and the type filter,
 * - the breadcrumb, the keyboard moves within the contents and the one activation seam
 *   (`itemAction`: what a double-click / Enter does, PB04; drag = project-drop.ts, the context
 *   menu = file-ops-model.ts, on the same item data).
 * Each file is classified (shader / SDF map / scene / recording / LUT / image / project.json /
 * other); shader items carry the editable function they are (editor/functions/registry.ts) with
 * its active / unsaved / compile-error marks; an item that does nothing says why (RV01 `reason`).
 * Pure: vitest `project-model.test.ts`.
 */
import { TEXTURE_FILE_RULE, TEXTURES_DIR } from '@render-riff/scene';
import { textureOfPath } from '../../../shared/project-texture-refs';
import {
  AUDIO_DIR,
  AUDIO_FORMAT_ADVICE,
  hasAudioExtension,
  isAudioPath,
} from '../../../shared/audio-files';
import type { RecordingInfo } from '../../../shared/capture';
import type { ProjectTreeEntry } from '../../../shared/project-tree';
import { isSceneName } from '@render-riff/scene';
import type { EditableFunction } from '../editor/functions/registry';
import { postIdOfPath } from '../selection/post-file-selection';
import { materialIdOfPath } from '../selection/material-selection';

/** The asset types of the filter, the icons and the colour strips (asset-types.tsx). */
export type AssetType =
  'shader' | 'sdf' | 'scene' | 'recording' | 'lut' | 'image' | 'texture' | 'audio' | 'other';

export type FileKind =
  | 'shader'
  | 'sdf'
  | 'scene'
  | 'recording'
  | 'lut'
  | 'image'
  | 'texture'
  | 'audio'
  | 'project'
  | 'other';

/** The "Recordings (app data)" virtual folder; a project path never starts with `/`. */
export const RECORDINGS_FOLDER = '/recordings';
export const RECORDINGS_FOLDER_NAME = 'Recordings (app data)';

export type ProjectItem = {
  /**
   * Path relative to the project root, `/` separators. Recordings of the virtual folder:
   * `${RECORDINGS_FOLDER}/<file>`.
   */
  path: string;
  name: string;
  /** The folder the item is in (`''` = the project root; RECORDINGS_FOLDER for app recordings). */
  folder: string;
  kind: 'dir' | FileKind;
  /** File items: the type (filter, icon, colour strip). */
  assetType?: AssetType;
  /** Greyed (does nothing on click / Enter). */
  inert: boolean;
  /** RV01 (review try-out F6): why an inert file item does nothing (the item's tooltip). */
  reason?: string;
  /** Modification time, ms since epoch (list view). */
  mtimeMs?: number;
  /** Shown instead of the type (a recording's length, a material). */
  detail?: string;
  /** Shader / SDF items with an editable function: the function id (activating shows it). */
  functionId?: string;
  active?: boolean;
  dirty?: boolean;
  error?: boolean;
  /** LUT items: the `grade.lut` path (`<folder>/<name>.cube`), present only where it can load. */
  lutPath?: string;
  /** Scene items: this is the scene the editor has open. */
  open?: boolean;
  /** PB04: scene items another scene of `scenes/` the editor can open (`scenes/<name>.scene.json`). */
  scenePath?: string;
  /** project.json item: the project's name. */
  projectName?: string;
  /** Recordings of the virtual folder: the file name in the app's recordings folder. */
  recordingFile?: string;
  /** M3c: `materials/<id>.material.json`: choosing it shows the material in the Inspector. */
  materialId?: string;
  /** M4R: `post/<id>.post.json`: choosing it shows the file's state in the Inspector. */
  postId?: string;
};

type FunctionInfo = Pick<EditableFunction, 'id' | 'label' | 'sketch' | 'file'>;

export type ItemContext = {
  functions: readonly FunctionInfo[];
  activeId: string;
  dirtyIds: readonly string[];
  errorIds: readonly string[];
  /** Name of the scene open in the editor (`scenes/<name>.scene.json`). */
  sceneName: string | null;
  projectName: string | null;
};

export const SCENE_SUFFIX = '.scene.json';
const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.tga', '.exr', '.hdr'];

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const parentOf = (path: string): string => {
  const slash = path.lastIndexOf('/');
  return slash < 0 ? '' : path.slice(0, slash);
};

export function compareNames(a: string, b: string): number {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x < y ? -1 : x > y ? 1 : a < b ? -1 : a > b ? 1 : 0;
}

/** Folders first, then files; each by name, then by folder (search results). */
function compareItems(a: ProjectItem, b: ProjectItem): number {
  if ((a.kind === 'dir') !== (b.kind === 'dir')) return a.kind === 'dir' ? -1 : 1;
  return compareNames(a.name, b.name) || compareNames(a.folder, b.folder);
}

/** The parent an entry hangs off: its listed parent folder, else the root (a cap cut the parent). */
function parentsOf(entries: readonly ProjectTreeEntry[]): Map<string, string> {
  const dirs = new Set(entries.filter((e) => e.kind === 'dir').map((e) => e.path));
  const out = new Map<string, string>();
  for (const e of entries) {
    const p = parentOf(e.path);
    out.set(e.path, p === '' || dirs.has(p) ? p : '');
  }
  return out;
}

function fileItem(entry: ProjectTreeEntry, folder: string, ctx: ItemContext): ProjectItem {
  const { path } = entry;
  const name = baseName(path);
  const lower = name.toLowerCase();
  const segments = path.split('/');
  const base = { path, name, folder, mtimeMs: entry.mtimeMs };
  if (path === 'project.json')
    return {
      ...base,
      kind: 'project',
      assetType: 'other',
      inert: true,
      reason: 'the project file (its name is shown in the header)',
      ...(ctx.projectName !== null ? { projectName: ctx.projectName } : {}),
    };
  if (name.endsWith(SCENE_SUFFIX)) {
    const sceneName = name.slice(0, -SCENE_SUFFIX.length);
    // PB03 / PB04: the scene IPC knows `scenes/<name>.scene.json` only
    const openable = segments.length === 2 && segments[0] === 'scenes' && isSceneName(sceneName);
    const open = openable && sceneName === ctx.sceneName;
    if (open)
      return {
        ...base,
        kind: 'scene',
        assetType: 'scene',
        inert: true,
        open,
        reason: 'the scene open in the editor',
      };
    return openable
      ? { ...base, kind: 'scene', assetType: 'scene', inert: false, open, scenePath: path }
      : {
          ...base,
          kind: 'scene',
          assetType: 'scene',
          inert: true,
          open,
          reason: 'not openable: scenes open from scenes/<name>.scene.json',
        };
  }
  if (name.endsWith('.cube')) {
    // `grade.lut` loads `<folder>/<name>.cube`, one level under the project root
    return segments.length === 2
      ? { ...base, kind: 'lut', assetType: 'lut', inert: false, lutPath: path }
      : {
          ...base,
          kind: 'lut',
          assetType: 'lut',
          inert: true,
          reason:
            'not loadable: the grade LUT loads only a .cube one folder under the project (<folder>/<name>.cube)',
        };
  }
  if (name.endsWith('.glsl')) {
    const fn =
      segments.length === 2
        ? ctx.functions.find((f) => f.sketch === segments[0] && f.file === segments[1])
        : undefined;
    const kind = segments[0] === 'sdf' && segments.length === 2 ? 'sdf' : 'shader';
    if (!fn)
      return {
        ...base,
        kind,
        assetType: kind,
        inert: true,
        reason:
          kind === 'sdf'
            ? 'an SDF map the scene does not use (no SDF object references it)'
            : 'not an editable function of this project (no lane or scene uses this file)',
      };
    return {
      ...base,
      kind,
      assetType: kind,
      inert: false,
      functionId: fn.id,
      active: fn.id === ctx.activeId,
      dirty: ctx.dirtyIds.includes(fn.id),
      error: ctx.errorIds.includes(fn.id),
    };
  }
  if (lower.endsWith('.rrclip'))
    return {
      ...base,
      kind: 'recording',
      assetType: 'recording',
      inert: true,
      reason:
        'a recording in the project folder: the Source panel plays the recordings in "Recordings (app data)"',
    };
  if (hasAudioExtension(name)) {
    // CA2 (decision 0037 §2.1): the timeline reads audio from `audio/` only
    if (!isAudioPath(path))
      return {
        ...base,
        kind: 'audio',
        assetType: 'audio',
        inert: true,
        reason: `audio is used from the ${AUDIO_DIR}/ folder: move it there (or drop it on the Project panel to copy it in)`,
      };
    const lossy = lower.endsWith('.mp3') || lower.endsWith('.m4a');
    return {
      ...base,
      kind: 'audio',
      assetType: 'audio',
      inert: false,
      reason: lossy
        ? `drag it onto a timeline to use it as the audio; ${AUDIO_FORMAT_ADVICE}`
        : 'drag it onto a timeline to use it as the audio',
    };
  }
  const materialId = materialIdOfPath(path);
  if (materialId !== null)
    return {
      ...base,
      kind: 'other',
      assetType: 'other',
      inert: false,
      detail: 'Material',
      materialId,
    };
  const postId = postIdOfPath(path);
  if (postId !== null)
    return {
      ...base,
      kind: 'other',
      assetType: 'other',
      inert: false,
      detail: 'Post pass',
      postId,
    };
  if (textureOfPath(path) !== null)
    return {
      ...base,
      kind: 'texture',
      assetType: 'texture',
      inert: false,
      reason:
        'materials use it: choose it in the Textures of a material, or drag it onto one of them',
    };
  if (IMAGE_EXTENSIONS.some((x) => lower.endsWith(x)))
    return {
      ...base,
      kind: 'image',
      assetType: 'image',
      inert: true,
      reason: `materials use the images of ${TEXTURES_DIR}/ (${TEXTURE_FILE_RULE}): drop it on the Project panel to copy it in`,
    };
  return {
    ...base,
    kind: 'other',
    assetType: 'other',
    inert: true,
    reason: 'not a file type the app uses',
  };
}

function dirItem(entry: ProjectTreeEntry, folder: string): ProjectItem {
  return {
    path: entry.path,
    name: baseName(entry.path),
    folder,
    kind: 'dir',
    inert: false,
    mtimeMs: entry.mtimeMs,
  };
}

function entryItem(entry: ProjectTreeEntry, folder: string, ctx: ItemContext): ProjectItem {
  return entry.kind === 'dir' ? dirItem(entry, folder) : fileItem(entry, folder, ctx);
}

/** The recordings the Source panel plays (still in the app's user data, not the project). */
export function recordingItems(recordings: readonly RecordingInfo[]): ProjectItem[] {
  return recordings
    .map((r): ProjectItem => ({
      path: `${RECORDINGS_FOLDER}/${r.file}`,
      name: r.file,
      folder: RECORDINGS_FOLDER,
      kind: 'recording',
      assetType: 'recording',
      // PB04: a double-click makes it the capture playback clip (the Source panel plays it)
      inert: false,
      mtimeMs: r.modifiedAt,
      detail: `Recording, ${(r.durationMs / 1000).toFixed(1)} s`,
      recordingFile: r.file,
    }))
    .sort(compareItems);
}

export type FolderRow = {
  /** `''` = the project root; RECORDINGS_FOLDER = the virtual recordings folder. */
  path: string;
  name: string;
  depth: number;
  /** It has subfolders (an expander is drawn). */
  hasChildren: boolean;
  expanded: boolean;
  virtual?: true;
};

/** The folder tree, top to bottom: the root, its folders (subfolders of a collapsed one left out), the Recordings folder. */
export function folderRows(
  entries: readonly ProjectTreeEntry[],
  opts: { projectName: string | null; collapsed: ReadonlySet<string> },
): FolderRow[] {
  const parents = parentsOf(entries);
  const children = new Map<string, ProjectTreeEntry[]>();
  for (const e of entries) {
    if (e.kind !== 'dir') continue;
    const p = parents.get(e.path) ?? '';
    const list = children.get(p) ?? [];
    list.push(e);
    children.set(p, list);
  }
  const out: FolderRow[] = [
    {
      path: '',
      name: opts.projectName ?? 'Project',
      depth: 0,
      hasChildren: children.has(''),
      expanded: true,
    },
  ];
  const walk = (parent: string, depth: number) => {
    const list = [...(children.get(parent) ?? [])].sort((a, b) =>
      compareNames(baseName(a.path), baseName(b.path)),
    );
    for (const e of list) {
      const expanded = !opts.collapsed.has(e.path);
      out.push({
        path: e.path,
        name: baseName(e.path),
        depth,
        hasChildren: children.has(e.path),
        expanded,
      });
      if (expanded) walk(e.path, depth + 1);
    }
  };
  walk('', 1);
  out.push({
    path: RECORDINGS_FOLDER,
    name: RECORDINGS_FOLDER_NAME,
    depth: 0,
    hasChildren: false,
    expanded: true,
    virtual: true,
  });
  return out;
}

/** The items directly in `folder` (folders first, then files, each by name). */
export function folderItems(
  entries: readonly ProjectTreeEntry[],
  folder: string,
  ctx: ItemContext,
  recordings: readonly RecordingInfo[],
): ProjectItem[] {
  if (folder === RECORDINGS_FOLDER) return recordingItems(recordings);
  const parents = parentsOf(entries);
  return entries
    .filter((e) => parents.get(e.path) === folder)
    .map((e) => entryItem(e, folder, ctx))
    .sort(compareItems);
}

export type TypeFilter = 'all' | AssetType;

export type ContentsQuery = { folder: string; query: string; filter: TypeFilter };

/**
 * What the contents pane shows: with a search text, every folder / file / app recording whose
 * name contains it (whole project, ignoring case); else the folder's items. A type filter keeps
 * only that type (folders left out).
 */
export function visibleItems(
  entries: readonly ProjectTreeEntry[],
  q: ContentsQuery,
  ctx: ItemContext,
  recordings: readonly RecordingInfo[],
): ProjectItem[] {
  const text = q.query.trim().toLowerCase();
  const typed = (items: ProjectItem[]) =>
    q.filter === 'all' ? items : items.filter((i) => i.assetType === q.filter);
  if (text === '') return typed(folderItems(entries, q.folder, ctx, recordings));
  const parents = parentsOf(entries);
  const all = [
    ...entries.map((e) => entryItem(e, parents.get(e.path) ?? '', ctx)),
    ...recordingItems(recordings),
  ];
  return typed(all.filter((i) => i.name.toLowerCase().includes(text))).sort(
    (a, b) => compareNames(a.name, b.name) || compareNames(a.folder, b.folder),
  );
}

export type Crumb = { path: string; name: string };

/** `<project> > a > b`: each part with the folder path it opens. */
export function breadcrumb(folder: string, projectName: string | null): Crumb[] {
  if (folder === RECORDINGS_FOLDER)
    return [{ path: RECORDINGS_FOLDER, name: RECORDINGS_FOLDER_NAME }];
  const out: Crumb[] = [{ path: '', name: projectName ?? 'Project' }];
  if (folder === '') return out;
  const segs = folder.split('/');
  segs.forEach((name, i) => out.push({ path: segs.slice(0, i + 1).join('/'), name }));
  return out;
}

/** The selected folder, or its nearest listed parent when it is gone (renamed / deleted on disk). */
export function resolveFolder(entries: readonly ProjectTreeEntry[], folder: string): string {
  if (folder === RECORDINGS_FOLDER || folder === '') return folder;
  const dirs = new Set(entries.filter((e) => e.kind === 'dir').map((e) => e.path));
  for (let f = folder; f !== ''; f = parentOf(f)) if (dirs.has(f)) return f;
  return '';
}

export type ItemActionKind =
  | { kind: 'open-folder'; path: string }
  | { kind: 'select-function'; id: string }
  | { kind: 'select-material'; id: string }
  | { kind: 'load-lut'; path: string }
  | { kind: 'select-post'; id: string }
  | { kind: 'open-scene'; path: string }
  | { kind: 'play-recording'; file: string };

/**
 * What activating an item does (PB04, UE5: double-click / Enter; a single click only selects);
 * null = nothing (the tooltip says why). Q122: folder = open it, shader = its function in the
 * Code tab, LUT = applied to a Post Process Volume, scene = open it (PB03), app recording = the
 * capture playback clip, a material = its values in the Inspector (M3c; a single click too).
 */
export function itemAction(item: ProjectItem): ItemActionKind | null {
  if (item.kind === 'dir') return { kind: 'open-folder', path: item.path };
  if (item.functionId !== undefined) return { kind: 'select-function', id: item.functionId };
  if (item.materialId !== undefined) return { kind: 'select-material', id: item.materialId };
  if (item.postId !== undefined) return { kind: 'select-post', id: item.postId };
  if (item.lutPath !== undefined) return { kind: 'load-lut', path: item.lutPath };
  if (item.scenePath !== undefined && !item.open)
    return { kind: 'open-scene', path: item.scenePath };
  if (item.recordingFile !== undefined) return { kind: 'play-recording', file: item.recordingFile };
  return null;
}

export type MoveKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown' | 'Home' | 'End';

/** The selected index after a key: left / right by one, up / down by a row (`columns`), clamped. -1 = none. */
export function moveSelection(index: number, key: MoveKey, columns: number, count: number): number {
  if (count === 0) return -1;
  if (index < 0) return key === 'End' ? count - 1 : 0;
  const step = Math.max(1, columns);
  const next =
    key === 'ArrowLeft'
      ? index - 1
      : key === 'ArrowRight'
        ? index + 1
        : key === 'ArrowUp'
          ? index - step
          : key === 'ArrowDown'
            ? index + step
            : key === 'Home'
              ? 0
              : count - 1;
  return Math.min(count - 1, Math.max(0, next));
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** `YYYY-MM-DD HH:MM` in local time ('' when unknown). */
export function formatModified(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return '';
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
