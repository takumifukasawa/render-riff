/**
 * PB06 (decision 0016 Q124 rewrite): what a Rename in the Project panel changes in the places
 * that refer to a project file by path, as pure functions over scene data. Both sides use them:
 * main plans and writes the saved scenes (`main/project-files-rename.ts`), the editor applies the
 * same ops to the open scene as one undoable edit (`scene/scene-edits.ts`), so the two never
 * disagree on what a reference is.
 *
 * Two kinds of reference exist in a scene: an SDF object's map (its primary's `data.map`, a file name in
 * `sdf/`) and a Post Process Volume's LUT (its `data.grade.lut.path`, `<folder>/<name>.cube`).
 * Both must keep a shape the app can load (`sdf/<name>.glsl`, `<folder>/<name>.cube` with sketch
 * names), so a rename that would make a reference unloadable (`sdf/a.glsl` -> `sdf/a b.glsl`,
 * the `sdf` folder itself, a LUT renamed to `.txt`) is refused up front (`problem`), before
 * anything is renamed.
 */
import {
  POST_LUT_PATH_ID,
  POST_PROCESS_ACTOR,
  SDF_MAP_SKETCH,
  isSdfMapFile,
  postFieldPath,
  postFieldRaw,
  primaryData,
  primaryDataPath,
  primaryType,
  type JsonObject,
  type Scene,
  type SceneOp,
  type ScenePath,
} from '@render-riff/scene';
import { isWithin } from './project-files';

const SKETCH_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SKETCH_FILE_RE = /^[A-Za-z0-9_-]{1,64}\.(glsl|cube)$/;

/** A rename: `from` -> `to`, project-relative paths of a file or a folder. */
export type RenamedItem = { from: string; to: string };

/** `path` after `item` was renamed: inside it = moved, else null (not affected). */
export function renamedPath(path: string, item: RenamedItem): string | null {
  return isWithin(path, item.from) ? item.to + path.slice(item.from.length) : null;
}

/** `<sketch>/<file>` with the names the sketch IPC accepts (an editable function's file). */
export function isSketchFilePath(path: string): boolean {
  const parts = path.split('/');
  return parts.length === 2 && SKETCH_NAME_RE.test(parts[0]!) && SKETCH_FILE_RE.test(parts[1]!);
}

/** `<folder>/<name>.cube`, loadable through the sketch IPC. */
export const isLutPath = (path: string): boolean =>
  isSketchFilePath(path) && path.endsWith('.cube');

/** `sdf/<name>.glsl`; returns the map file name, or null. */
export function sdfMapOfPath(path: string): string | null {
  const prefix = `${SDF_MAP_SKETCH}/`;
  if (!path.startsWith(prefix)) return null;
  const file = path.slice(prefix.length);
  return isSdfMapFile(file) ? file : null;
}

/** The stage-1 free-particles function (renderer app-functions.ts): its file cannot move. */
const FREE_PARTICLES_FILE_ID = 'free-particles.acceleration';

/** One scene value that follows the rename. */
export type RefChange = {
  /** The entity (`id`) and its name (for messages). */
  id: string;
  name: string;
  kind: 'SDF object' | 'Post Process Volume';
  /** Where in the entity (`primaryDataPath(e, 'map')`). */
  path: ScenePath;
  /** Project-relative file path before / after (`sdf/a.glsl`, `luts/warm.cube`). */
  from: string;
  to: string;
  /** The value stored in the scene before / after (`a.glsl` for a map, the path for a LUT). */
  oldValue: string;
  newValue: string;
};

export type RefChanges = {
  changes: RefChange[];
  /** Why the rename cannot be done (a reference would become unloadable), or null. */
  problem: string | null;
};

/** The references in `scene` that `item` moves (authored entities), and any that cannot follow. */
export function renameRefChanges(scene: Scene, item: RenamedItem): RefChanges {
  const changes: RefChange[] = [];
  let problem: string | null = null;
  const note = (p: string) => (problem ??= p);
  for (const e of scene.entities) {
    const type = primaryType(e);
    const data: JsonObject = primaryData(e) ?? {};
    if (type === 'sdf' && typeof data['map'] === 'string') {
      const from = `${SDF_MAP_SKETCH}/${data['map']}`;
      const to = renamedPath(from, item);
      if (to === null) continue;
      const map = sdfMapOfPath(to);
      if (map === null)
        note(
          `SDF object "${e.name}" uses ${from}: it would become ${to}, but an SDF map must be ` +
            `${SDF_MAP_SKETCH}/<letters, digits, _ or ->.glsl`,
        );
      else
        changes.push({
          id: e.id,
          name: e.name,
          kind: 'SDF object',
          path: primaryDataPath(e, 'map'),
          from,
          to,
          oldValue: data['map'],
          newValue: map,
        });
    }
    if (type === POST_PROCESS_ACTOR) {
      const lut = postFieldRaw(data, POST_LUT_PATH_ID);
      if (typeof lut !== 'string' || lut === '') continue;
      const to = renamedPath(lut, item);
      if (to === null) continue;
      if (!isLutPath(to))
        note(
          `Post Process Volume "${e.name}" uses ${lut}: it would become ${to}, but a LUT must be ` +
            '<folder>/<name>.cube with letters, digits, _ or - in both names',
        );
      else
        changes.push({
          id: e.id,
          name: e.name,
          kind: 'Post Process Volume',
          path: primaryDataPath(e, ...postFieldPath(POST_LUT_PATH_ID)),
          from: lut,
          to,
          oldValue: lut,
          newValue: to,
        });
    }
  }
  return { changes, problem };
}

/** The scene ops that apply `changes` (one `set` each; the same ops in main and the editor). */
export const renameRefOps = (changes: readonly RefChange[]): SceneOp[] =>
  changes.map((c) => ({ op: 'set', id: c.id, path: c.path, value: c.newValue }));

/** `SDF object "Ball"`-style names of the references, each once. */
export const refChangeNames = (changes: readonly RefChange[]): string[] => [
  ...new Set(changes.map((c) => `${c.kind} "${c.name}"`)),
];

/** What `main` tells the panel about the saved scenes after a Rename. */
export type RenameRefsReport = {
  /** Saved scenes (`scenes/<name>.scene.json`) rewritten, with how many references each. */
  updated: { scene: string; count: number }[];
  /**
   * Scenes the editor holds open: main never writes them (the editor rewrites its own, as one
   * undo step); the ones that refer to the item are listed so the editor can tell if one of them
   * is not the scene it has open.
   */
  openReferrers: string[];
  /** Scenes that could not be rewritten after the rename (the reason each); they still use the old path. */
  failed: { scene: string; reason: string }[];
  /** Scenes that could not be read (so maybe still refer to the item), or the scan limits hit. */
  notChecked: string | null;
  /**
   * PB07 (Q130): the fixed functions (lane / field / post / material) whose file the rename moved,
   * written to `project.json` (`settings.functionFiles`) so they keep using it after a restart;
   * `problem` = the map could not be written (they then follow for this session only).
   */
  functionFiles: { moved: string[]; problem: string | null };
};

export type ProjectRenameResult =
  { ok: true; path: string; refs: RenameRefsReport } | { ok: false; reason: string };

/** A rename of nothing that scenes refer to. */
export const noRenameRefs = (): RenameRefsReport => ({
  updated: [],
  openReferrers: [],
  failed: [],
  notChecked: null,
  functionFiles: { moved: [], problem: null },
});

/**
 * The editable functions' files (lane / field / post / material): whether the new name still
 * loads (`isSketchFilePath`). Returns why not (the first function), or null. `sdf.*` functions
 * need `sdf/<name>.glsl`.
 */
export function functionRenameProblem(
  item: RenamedItem,
  functions: readonly { id: string; label: string; sketch: string; file: string }[],
): string | null {
  for (const f of functions) {
    const path = `${f.sketch}/${f.file}`;
    const to = renamedPath(path, item);
    if (to === null) continue;
    // PB07: the free-particles function's file is not in the project's function file map
    if (f.id === FREE_PARTICLES_FILE_ID)
      return `${path} is the file of ${f.label}: it cannot be renamed (the app always reads it there)`;
    const ok = f.id.startsWith('sdf.')
      ? sdfMapOfPath(to) !== null
      : isSketchFilePath(to) && to.endsWith('.glsl');
    if (!ok)
      return (
        `${path} is the file of ${f.label}: its new path ${to} could not be loaded ` +
        `(${f.id.startsWith('sdf.') ? 'sdf/' : '<folder>/'}<letters, digits, _ or ->.glsl)`
      );
  }
  return null;
}
