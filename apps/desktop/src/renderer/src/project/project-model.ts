/**
 * Plain data behind the Project panel (U05, PJ03): the project folder as a tree (Unity Project
 * window / UE Content Browser, compact). Main lists the folder (flat, bounded:
 * shared/project-tree.ts); this nests, sorts (folders first, then by name), classifies each file
 * (shader / SDF map / scene / LUT / project.json / other) and flattens it to the rows to draw,
 * honouring the collapsed folders. Shader rows carry the editable function they are (the function
 * registry, editor/functions/registry.ts) with its active / unsaved / compile-error marks.
 * Pure: vitest `project-model.test.ts`.
 */
import type { RecordingInfo } from '../../../shared/capture';
import type { ProjectTreeEntry } from '../../../shared/project-tree';
import type { EditableFunction } from '../editor/functions/registry';

export type FileKind = 'shader' | 'sdf' | 'scene' | 'lut' | 'project' | 'other';

export type TreeRow = {
  /** Path relative to the project root, `/` separators. */
  path: string;
  name: string;
  depth: number;
  kind: 'dir' | FileKind;
  /** dir rows: the folder is expanded. */
  expanded?: boolean;
  /** Short type label shown at the right ("GLSL", "SDF", "scene", "LUT", ...). */
  label: string;
  /** Greyed and not clickable. */
  inert: boolean;
  /** RV01 (review try-out F6): why an inert file row does nothing (the row's tooltip). */
  reason?: string;
  /** Shader / SDF rows with an editable function: the function id (clicking shows it). */
  functionId?: string;
  active?: boolean;
  dirty?: boolean;
  error?: boolean;
  /** LUT rows: the `grade.lut` path (`<folder>/<name>.cube`), present only where it can load. */
  lutPath?: string;
  /** scene rows: this is the scene the editor has open. */
  open?: boolean;
  /** project.json row: the project's name. */
  projectName?: string;
};

type FunctionInfo = Pick<EditableFunction, 'id' | 'label' | 'sketch' | 'file'>;

export type TreeContext = {
  functions: readonly FunctionInfo[];
  activeId: string;
  dirtyIds: readonly string[];
  errorIds: readonly string[];
  /** Name of the scene open in the editor (`scenes/<name>.scene.json`). */
  sceneName: string | null;
  projectName: string | null;
  /** Paths of folders the user collapsed. */
  collapsed: ReadonlySet<string>;
};

export const SCENE_SUFFIX = '.scene.json';

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

export function compareNames(a: string, b: string): number {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x < y ? -1 : x > y ? 1 : a < b ? -1 : a > b ? 1 : 0;
}

type Node = { entry: ProjectTreeEntry; children: Node[] };

/** Nest the flat listing: folders first, then files, each by name. A path with no listed parent hangs off the root. */
function nest(entries: readonly ProjectTreeEntry[]): Node[] {
  const byPath = new Map<string, Node>();
  const roots: Node[] = [];
  for (const entry of [...entries].sort((a, b) => a.path.length - b.path.length)) {
    const node: Node = { entry, children: [] };
    byPath.set(entry.path, node);
    const slash = entry.path.lastIndexOf('/');
    const parent = slash < 0 ? undefined : byPath.get(entry.path.slice(0, slash));
    (parent ? parent.children : roots).push(node);
  }
  const sort = (nodes: Node[]) => {
    nodes.sort((a, b) =>
      a.entry.kind !== b.entry.kind
        ? a.entry.kind === 'dir'
          ? -1
          : 1
        : compareNames(baseName(a.entry.path), baseName(b.entry.path)),
    );
    for (const n of nodes) sort(n.children);
  };
  sort(roots);
  return roots;
}

function fileRow(path: string, depth: number, ctx: TreeContext): TreeRow {
  const name = baseName(path);
  const segments = path.split('/');
  const base = { path, name, depth };
  if (path === 'project.json')
    return {
      ...base,
      kind: 'project',
      label: 'project',
      inert: true,
      reason: 'the project file (its name is shown in the header)',
      ...(ctx.projectName !== null ? { projectName: ctx.projectName } : {}),
    };
  if (path.endsWith(SCENE_SUFFIX)) {
    const sceneName = name.slice(0, -SCENE_SUFFIX.length);
    const open = segments.length === 2 && segments[0] === 'scenes' && sceneName === ctx.sceneName;
    return {
      ...base,
      kind: 'scene',
      label: 'scene',
      // opening another scene is not offered yet (the editor loads `main` at start)
      inert: true,
      open,
      reason: open
        ? 'the scene open in the editor'
        : 'opening another scene is not available yet (the editor opens scenes/main at start)',
    };
  }
  if (name.endsWith('.cube')) {
    // `grade.lut` loads `<folder>/<name>.cube`, one level under the project root
    return segments.length === 2
      ? { ...base, kind: 'lut', label: 'LUT', inert: false, lutPath: path }
      : {
          ...base,
          kind: 'lut',
          label: 'LUT',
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
    const label = kind === 'sdf' ? 'SDF' : 'GLSL';
    if (!fn)
      return {
        ...base,
        kind,
        label,
        inert: true,
        reason:
          kind === 'sdf'
            ? 'an SDF map the scene does not use (no SDF object references it)'
            : 'not an editable function of this project (no lane or scene uses this file)',
      };
    return {
      ...base,
      kind,
      label,
      inert: false,
      functionId: fn.id,
      active: fn.id === ctx.activeId,
      dirty: ctx.dirtyIds.includes(fn.id),
      error: ctx.errorIds.includes(fn.id),
    };
  }
  return { ...base, kind: 'other', label: '', inert: true, reason: 'not a file type the app uses' };
}

/** The rows to draw, top to bottom (children of a collapsed folder are left out). */
export function projectTreeRows(entries: readonly ProjectTreeEntry[], ctx: TreeContext): TreeRow[] {
  const out: TreeRow[] = [];
  const walk = (nodes: Node[], depth: number) => {
    for (const n of nodes) {
      const { path, kind } = n.entry;
      if (kind === 'file') {
        out.push(fileRow(path, depth, ctx));
        continue;
      }
      const expanded = !ctx.collapsed.has(path);
      out.push({
        path,
        name: baseName(path),
        depth,
        kind: 'dir',
        expanded,
        label: '',
        inert: false,
      });
      if (expanded) walk(n.children, depth + 1);
    }
  };
  walk(nest(entries), 0);
  return out;
}

export type RecordingRow = { name: string; kind: string; value: string };

/** The recordings the Source panel plays (still in the app's user data, not the project). */
export function recordingRows(recordings: readonly RecordingInfo[]): RecordingRow[] {
  return recordings.map((r) => ({
    name: r.file,
    kind: `Recording, ${(r.durationMs / 1000).toFixed(1)} s`,
    value: r.file,
  }));
}
