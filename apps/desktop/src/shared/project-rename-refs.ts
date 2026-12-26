/**
 * PB06 (decision 0016 Q124 rewrite): what a Rename in the Project panel changes in the places
 * that refer to a project file by path, as pure functions over scene data. Both sides use them:
 * main plans and writes the saved scenes (`main/project-files-rename.ts`), the editor applies the
 * same ops to the open scene as one undoable edit (`scene/scene-edits.ts`), so the two never
 * disagree on what a reference is.
 *
 * Four kinds of reference exist in a scene: an SDF object's map (its primary's `data.map`, a file name
 * in `sdf/`), a Post Process Volume's LUT (its `data.grade.lut.path`, `<folder>/<name>.cube`),
 * (DA1) a particles entity's effect (`data.lane`: project-effect-refs.ts) and
 * (M2d) a mesh's material (`data.material`, the id of `materials/<id>.material.json`; a mesh that
 * names none uses `default`, which is no reference: project-material-refs.ts).
 * All must keep a shape the app can load (`sdf/<name>.glsl`, `<folder>/<name>.cube` with sketch
 * names), so a rename that would make a reference unloadable (`sdf/a.glsl` -> `sdf/a b.glsl`,
 * the `sdf` folder itself, a LUT renamed to `.txt`) is refused up front (`problem`), before
 * anything is renamed.
 */
import { isPostShaderFile, POST_DIR } from '@render-riff/features';
import {
  MATERIALS_DIR,
  POST_LUT_PATH_ID,
  POST_PROCESS_ACTOR,
  SDF_MAP_SKETCH,
  isMaterialShaderFile,
  isSdfMapFile,
  materialRefOf,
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
import {
  EFFECT_PATH_RULE,
  VFX_FOLDER,
  effectIdOfPath,
  effectPath,
  effectRefOf,
  effectRenameProblem,
} from './project-effect-refs';
import { materialOfPath, materialPath } from './project-material-refs';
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

/** M2c: `materials/<name>.glsl` (a material's shader); returns the file name, or null. */
export function materialShaderOfPath(path: string): string | null {
  const prefix = `${MATERIALS_DIR}/`;
  if (!path.startsWith(prefix)) return null;
  const file = path.slice(prefix.length);
  return isMaterialShaderFile(file) ? file : null;
}

/** G5P3: `post/<name>.glsl` (a post pass's shader); returns the file name, or null. */
export function postShaderOfPath(path: string): string | null {
  const prefix = `${POST_DIR}/`;
  if (!path.startsWith(prefix)) return null;
  const file = path.slice(prefix.length);
  return isPostShaderFile(file) ? file : null;
}

const VFX_MODULE_FILE_RE = /^[A-Za-z0-9_-]{1,64}\.glsl$/;

/** `vfx/<name>.glsl` (a custom module file); returns the file name, or null. */
export function vfxModuleFileOfPath(path: string): string | null {
  const prefix = `${VFX_FOLDER}/`;
  if (!path.startsWith(prefix)) return null;
  const file = path.slice(prefix.length);
  return VFX_MODULE_FILE_RE.test(file) ? file : null;
}

const EFFECT_STACKS = ['emitter', 'initialize', 'update', 'render'] as const;

/**
 * G2a-2: the custom module files (names in `vfx/`) an effect file names in its stacks (the same
 * entries as packages/vfx `customModuleRefs`; the editor lists a function for each).
 */
export function effectModuleFiles(doc: unknown): string[] {
  if (typeof doc !== 'object' || doc === null) return [];
  const out: string[] = [];
  for (const stage of EFFECT_STACKS) {
    const list = (doc as Record<string, unknown>)[stage];
    if (!Array.isArray(list)) continue;
    for (const m of list) {
      const module =
        typeof m === 'object' && m !== null ? (m as Record<string, unknown>)['module'] : null;
      if (typeof module === 'string' && module.endsWith('.glsl') && !out.includes(module))
        out.push(module);
    }
  }
  return out;
}

/**
 * G2a-2: an effect file's custom module references (`{"module": "<name>.glsl"}` in a stack, a
 * file in `vfx/`) after `item` was renamed. `doc` = the parsed effect file. Returns the new document
 * (a copy; `doc` is untouched) and how many entries changed, or a problem when a reference would no
 * longer load (`vfx/<name>.glsl`).
 */
export function renameEffectModuleRefs(
  doc: unknown,
  item: RenamedItem,
): { doc: unknown; count: number; problem: string | null } {
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc))
    return { doc, count: 0, problem: null };
  const next: Record<string, unknown> = { ...(doc as Record<string, unknown>) };
  let count = 0;
  for (const stage of EFFECT_STACKS) {
    const list = next[stage];
    if (!Array.isArray(list)) continue;
    next[stage] = list.map((m: unknown) => {
      if (typeof m !== 'object' || m === null) return m;
      const module = (m as Record<string, unknown>)['module'];
      if (typeof module !== 'string' || !module.endsWith('.glsl')) return m;
      const to = renamedPath(`${VFX_FOLDER}/${module}`, item);
      if (to === null) return m;
      const file = vfxModuleFileOfPath(to);
      if (file === null) {
        count = -1;
        return m;
      }
      if (count >= 0) count++;
      return { ...(m as Record<string, unknown>), module: file };
    });
    if (count < 0)
      return {
        doc,
        count: 0,
        problem:
          `its custom module ${VFX_FOLDER}/<name>.glsl would move to a path that does not load ` +
          `(${VFX_FOLDER}/<letters, digits, _ or ->.glsl)`,
      };
  }
  return { doc: count > 0 ? next : doc, count, problem: null };
}

/**
 * Effect file `path` (its name before the rename; `doc` = the parsed file) after `item` was renamed:
 * DA1 its own `id` when it is the item, else its custom module references.
 */
export function renameInEffect(
  path: string,
  doc: unknown,
  item: RenamedItem,
): { doc: unknown; count: number; problem: string | null } {
  if (path !== item.from) return renameEffectModuleRefs(doc, item);
  const none = (problem: string) => ({ doc, count: 0, problem });
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc))
    return none('it is not a JSON object: correct it first');
  const problem = effectRenameProblem(item.from, item.to);
  if (problem !== null) return none(problem);
  const id = effectIdOfPath(item.to);
  return (doc as Record<string, unknown>)['id'] === id
    ? { doc, count: 0, problem: null }
    : { doc: { ...doc, id }, count: 1, problem: null };
}

/** The stage-1 free-particles function (renderer app-functions.ts): its file cannot move. */
const FREE_PARTICLES_FILE_ID = 'free-particles.acceleration';

/** One scene value that follows the rename. */
export type RefChange = {
  /** The entity (`id`) and its name (for messages). */
  id: string;
  name: string;
  kind: 'SDF object' | 'Post Process Volume' | 'Mesh' | 'Particles';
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
      const map = to === null ? null : sdfMapOfPath(to);
      if (to === null) {
        // (its material may still move)
      } else if (map === null)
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
    const material = materialRefOf(e);
    if (material !== undefined) {
      const kind = type === 'sdf' ? 'SDF object' : 'Mesh';
      const from = materialPath(material);
      const to = renamedPath(from, item);
      if (to === null) continue;
      const id = materialOfPath(to);
      if (id === null)
        note(
          `${kind} "${e.name}" uses ${from}: it would become ${to}, but a material must be ` +
            `${MATERIALS_DIR}/<letters, digits, _ or ->.material.json`,
        );
      else
        changes.push({
          id: e.id,
          name: e.name,
          kind,
          path: primaryDataPath(e, 'material'),
          from,
          to,
          oldValue: material,
          newValue: id,
        });
    }
    const effect = effectRefOf(e);
    if (effect !== undefined) {
      const from = effectPath(effect);
      const to = renamedPath(from, item);
      if (to === null) continue;
      const id = effectIdOfPath(to);
      if (id === null)
        note(
          `Particles "${e.name}" uses ${from}: it would become ${to}, but an effect must be ` +
            EFFECT_PATH_RULE,
        );
      else
        changes.push({
          id: e.id,
          name: e.name,
          kind: 'Particles',
          path: primaryDataPath(e, 'lane'),
          from,
          to,
          oldValue: effect,
          newValue: id,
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
  /**
   * Saved scenes (`scenes/<name>.scene.json`) rewritten, with how many references each; an effect
   * or a post file is named by its path.
   */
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
  /**
   * G5P4: the MIDI slots whose param got a new id with the renamed post file (`project.json`
   * `settings.midi.targets`); `problem` = they could not be written and drive nothing now.
   * Absent: the rename changes no param id.
   */
  midi?: { slots: number[]; problem: string | null };
  /**
   * M4R: the param ids of `remote.json` (controls, presets) that follow the same way; `problem` = the
   * file could not be read or written: it was left as it is. Absent: as `midi`.
   */
  remote?: { ids: string[]; problem: string | null };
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

/** The post chain's own slots: their file is theirs by the function file map. */
const POST_SLOTS: ReadonlySet<string> = new Set(['post.grade', 'post.fullpass']);

/** The functions whose file is their identity: the folder it must stay in. */
const FILE_FUNCTIONS = [
  { prefix: 'sdf.', folder: SDF_MAP_SKETCH, fileOf: sdfMapOfPath },
  { prefix: 'vfxModule.', folder: VFX_FOLDER, fileOf: vfxModuleFileOfPath },
  { prefix: 'material.', folder: MATERIALS_DIR, fileOf: materialShaderOfPath },
  { prefix: 'post.', folder: POST_DIR, fileOf: postShaderOfPath },
] as const;

/**
 * The editable functions' files (field / post / material / SDF map / VFX module): whether the new
 * name still loads (`isSketchFilePath`). Returns why not (the first function), or null. `sdf.*`
 * functions need `sdf/<name>.glsl`, `vfxModule.*` functions (G2a-2) `vfx/<name>.glsl`, `material.*`
 * functions (M2c) `materials/<name>.glsl`, a post pass's (G5P3) `post/<name>.glsl`.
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
    const own = FILE_FUNCTIONS.find((x) => f.id.startsWith(x.prefix) && !POST_SLOTS.has(f.id));
    const ok = own ? own.fileOf(to) !== null : isSketchFilePath(to) && to.endsWith('.glsl');
    if (!ok)
      return (
        `${path} is the file of ${f.label}: its new path ${to} could not be loaded ` +
        `(${own?.folder ?? '<folder>'}/<letters, digits, _ or ->.glsl)`
      );
  }
  return null;
}
