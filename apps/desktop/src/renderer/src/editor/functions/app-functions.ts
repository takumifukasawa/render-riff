/**
 * The app's editable functions (T309), registered once on the app-wide `FunctionRegistry`:
 *
 * - `free-particles.acceleration`: stage 1's particle `acceleration(position, velocity, time)`,
 *   the editable function of the free-particles lane (template kind `particle`, fragment
 *   `acceleration`); file `sketches/default/acceleration.glsl` (unchanged since stage 1); applied
 *   through the stage-1 apply controller into the Engine.
 * - `vfxModule.<name>` (G2a-2): one per custom module file `sketches/vfx/<name>.glsl` an effect
 *   file names in a stack (`syncVfxModuleFunctions`, from the effect files the editor reads);
 *   applied on the engine side through the output window's effect documents
 *   (`stage3/vfx/vfx-docs.ts` `applyModuleText`: every effect naming the file is rebuilt). They
 *   replace the retired `vfx.<lane>.update` functions (`vfx-<lane>/update.glsl`).
 *
 * - `field.fieldUpdate`: the 3D grid field's cell update (`sketches/field/fieldUpdate.glsl`),
 *   applied through the stage-3 field pass (T309i).
 *
 * - `post.grade` / `post.fullpass` (T409): the post chain's `grade(color, uv)` slot and the whole
 *   fragment-shader pass (`sketches/post/grade.glsl`, `fullpass.glsl`), applied on the engine side
 *   through the host's user pipelines (host/user-passes.ts); no stage-3 view needed.
 *
 * - `sdf.<name>` (T416): one per SDF map file the scene references (`sketches/sdf/<name>.glsl`,
 *   fragment id `map`): registered by the editor when the scene document references the file
 *   (`syncSdfMapFunctions`), applied on the engine side (host/sdf-maps.ts).
 *
 * - `material.<name>` (M2c): one per GLSL file the materials in use name
 *   (`sketches/materials/<name>.glsl`): the output, which reads the material files, tells the
 *   editor the names (event `material.files`, `syncMaterialFunctions`); applied on the engine side
 *   (host/material-files.ts). Its Save applies the text too (App.tsx).
 *
 * - `post.<name>` (G5P3): one per GLSL file the post passes name (`sketches/post/<name>.glsl`), told
 *   by the output as the materials' are (event `post.files`, `syncPostFunctions`; host/post-passes.ts).
 *
 * Adding a function: build an `EditableFunction` and
 * `getFunctionRegistry().register(...)`; the switcher, shortcut, per-function files, unsaved-edit
 * keeping and diagnostics need nothing else.
 */
import { isPostShaderFile, POST_DIR } from '@render-riff/features';
import { isMaterialShaderFile, isSdfMapFile, MATERIALS_DIR } from '@render-riff/scene';
import type { FunctionFiles } from '../../../../shared/function-files';
import {
  effectModuleFiles,
  materialShaderOfPath,
  postShaderOfPath,
  renamedPath,
  sdfMapOfPath,
  vfxModuleFileOfPath,
  type RenamedItem,
} from '../../../../shared/project-rename-refs';
import type { ApplyOutcome } from '../../live/apply-controller';
import type { EditorDiagnostic } from '../diagnostics';
import {
  FREE_PARTICLES_FUNCTION_ID,
  VFX_MODULE_SKETCH,
  fieldFunction,
  fileIsIdentity,
  freeParticlesFunction,
  isVfxModuleFile,
  mappedFunction,
  materialFunction,
  materialFunctionId,
  materialShaderFileOf,
  postFullPassFunction,
  postGradeFunction,
  postShaderFileOf,
  postShaderFunction,
  postShaderFunctionId,
  sdfMapFunction,
  sdfMapFunctionId,
  vfxModuleFunction,
  vfxModuleFunctionId,
  type EditableFunction,
  type FunctionRoute,
} from '../../functions/function-table';
// F6-4: the function table itself is neutral (`functions/function-table.ts`, imported by the
// output side too); the editor's callers keep importing it from here.
export {
  FIELD_FUNCTION_ID,
  FREE_PARTICLES_FUNCTION_ID,
  POST_FULLPASS_FUNCTION_ID,
  POST_GRADE_FUNCTION_ID,
  VFX_MODULE_SKETCH,
  fieldFunction,
  freeParticlesFunction,
  isVfxModuleFile,
  mappedFunction,
  materialFunction,
  postFullPassFunction,
  postGradeFunction,
  sdfMapFileOf,
  sdfMapFunction,
  sdfMapFunctionId,
  setFunctionFiles,
  toResult,
  vfxModuleFileOf,
  vfxModuleFunction,
  vfxModuleFunctionId,
  vfxModuleOfPath,
  type FunctionRoute,
} from '../../functions/function-table';
import {
  FunctionRegistry,
  createFunctionRegistry,
  registerFunctionRegistry,
  replaceFunctionRegistry,
  retargetFunctionRegistry,
  unregisterFunctionRegistry,
} from './registry';
import {
  FunctionSessions,
  createFunctionSessions,
  isDirtyFunctionSessions,
  renamedFunctionSessions,
} from './sessions';

/**
 * Register a function for every module file in `files` not registered yet (the editor calls it
 * with the module files its effect files name). Like the SDF maps, a file stays registered once
 * seen. Returns the ids added. Without `route` the one of an earlier call is used (G3-6: the VFX
 * panel's "New custom module…" registers its file this way).
 */
export function syncVfxModuleFunctions(
  registry: FunctionRegistry,
  files: Iterable<string>,
  route?: FunctionRoute,
): string[] {
  if (route) moduleRoute = route;
  const added: string[] = [];
  for (const file of files) {
    if (!isVfxModuleFile(file)) continue;
    const id = vfxModuleFunctionId(file);
    if (registry.fns.some((f) => f.id === id)) continue;
    // G3-6: a call without `route` (a module file the VFX panel just made) uses the remembered one
    registerFunctionRegistry(registry, vfxModuleFunction(file, route ?? moduleRoute));
    added.push(id);
  }
  return added;
}

/**
 * G2a-2: the module files the project's effect files (`vfx/*.vfx.json`) name, read through the
 * sketch file API (a file that does not parse names none). Sorted, each once.
 */
export async function effectModuleFilesOf(sketch: {
  list(name: string): Promise<string[]>;
  load(name: string, file?: string): Promise<string>;
}): Promise<string[]> {
  const names = (await sketch.list(VFX_MODULE_SKETCH).catch(() => [] as string[])).filter((n) =>
    n.endsWith('.vfx.json'),
  );
  const out = new Set<string>();
  await Promise.all(
    names.map(async (n) => {
      try {
        for (const f of effectModuleFiles(JSON.parse(await sketch.load(VFX_MODULE_SKETCH, n))))
          out.add(f);
      } catch {
        // an effect file that cannot be read or parsed names no module here (the output window reports it)
      }
    }),
  );
  return [...out].sort();
}

/** The route module functions apply through (remembered from the sync; renames). */
let moduleRoute: FunctionRoute | undefined;

/**
 * Register a function for every SDF map file in `files` not registered yet (the editor calls it
 * when its scene document changes). Files stay registered once seen (an open editor tab is never
 * pulled away). Returns the ids added.
 */
export function syncSdfMapFunctions(
  registry: FunctionRegistry,
  files: Iterable<string>,
  route?: FunctionRoute,
): string[] {
  if (route) sdfRoute = route;
  const added: string[] = [];
  for (const file of files) {
    if (!isSdfMapFile(file)) continue;
    const id = sdfMapFunctionId(file);
    if (registry.fns.some((f) => f.id === id)) continue;
    registerFunctionRegistry(registry, sdfMapFunction(file, route));
    added.push(id);
  }
  return added;
}

/** The route SDF map functions apply through (remembered from the scene sync; PB06 renames). */
let sdfRoute: FunctionRoute | undefined;

/**
 * M2c: register a function for every material GLSL file in `files` not registered yet (names
 * inside `materials/`, from the output's `material.files`). Files stay registered once seen, like
 * the SDF maps. Returns the ids added.
 */
export function syncMaterialFunctions(
  registry: FunctionRegistry,
  files: Iterable<string>,
  route?: FunctionRoute,
): string[] {
  if (route) materialRoute = route;
  const added: string[] = [];
  for (const file of files) {
    if (!isMaterialShaderFile(file)) continue;
    const id = materialFunctionId(file);
    // a fixed function mapped to the same file (`functionFiles`) keeps it
    if (registry.fns.some((f) => f.id === id || (f.sketch === MATERIALS_DIR && f.file === file)))
      continue;
    registerFunctionRegistry(registry, materialFunction(file, route));
    added.push(id);
  }
  return added;
}

/**
 * G5P3: the same for the GLSL files the post passes name (names inside `post/`, from the output's
 * `post.files`).
 */
export function syncPostFunctions(
  registry: FunctionRegistry,
  files: Iterable<string>,
  route?: FunctionRoute,
): string[] {
  if (route) postRoute = route;
  const added: string[] = [];
  for (const file of files) {
    if (!isPostShaderFile(file)) continue;
    const id = postShaderFunctionId(file);
    // `post.grade` / `post.fullpass` mapped to the same file (`functionFiles`) keep it
    if (registry.fns.some((f) => f.id === id || (f.sketch === POST_DIR && f.file === file)))
      continue;
    registerFunctionRegistry(registry, postShaderFunction(file, route));
    added.push(id);
  }
  return added;
}

/** The route post pass functions apply through (remembered from the sync; renames). */
let postRoute: FunctionRoute | undefined;

/**
 * M2c: whether the editor applies the text of a file it saved / loaded by itself. The output runs a
 * material's (G5P3: a post pass's) file as it is on disk but does not hear of the app's own writes: a save, and the load
 * that created a missing file (its `Host` diagnostic: the output could not read it).
 */
export const materialFileApplies = (
  event: 'load' | 'save',
  id: string,
  diagnostics: readonly EditorDiagnostic[],
): boolean =>
  (materialShaderFileOf(id) !== null || postShaderFileOf(id) !== null) &&
  (event === 'save' || diagnostics.some((d) => d.stage === 'Host'));

/** The route material functions apply through (remembered from the sync; renames). */
let materialRoute: FunctionRoute | undefined;

/** The function of the file at `path` that takes the place of `id` (its file is its identity). */
function renamedFileFunction(id: string, path: string): EditableFunction | null {
  if (id.startsWith('sdf.')) {
    const file = sdfMapOfPath(path);
    return file === null ? null : sdfMapFunction(file, sdfRoute);
  }
  if (materialShaderFileOf(id) !== null) {
    const file = materialShaderOfPath(path);
    return file === null ? null : materialFunction(file, materialRoute);
  }
  if (postShaderFileOf(id) !== null) {
    const file = postShaderOfPath(path);
    return file === null ? null : postShaderFunction(file, postRoute);
  }
  const file = vfxModuleFileOfPath(path);
  return file === null ? null : vfxModuleFunction(file, moduleRoute);
}

/** A function whose file followed a rename of the Project panel (for the status / Console). */
export type FollowedFunction = {
  id: string;
  /** The id before (another one when the file is the function's identity). */
  was: string;
  label: string;
  from: string;
  to: string;
};

/**
 * DA2: why `item` must not take its new name now, or null: a function whose file is gone (deleted
 * in the Project panel, or outside) keeps its Code tab, and the unsaved text there would give way to
 * the renamed function's. Asked before anything is renamed, as `functionRenameProblem`.
 */
export function renameDraftProblem(
  registry: FunctionRegistry,
  sessions: FunctionSessions,
  item: RenamedItem,
): string | null {
  for (const fn of registry.fns) {
    const to = fileIsIdentity(fn.id) ? renamedPath(`${fn.sketch}/${fn.file}`, item) : null;
    const next = to === null ? null : renamedFileFunction(fn.id, to);
    if (next !== null && next.id !== fn.id && isDirtyFunctionSessions(sessions, next.id))
      return `${to}: the Code tab "${next.label}" still holds unsaved text of the deleted file of that name; choose another name`;
  }
  return null;
}

/**
 * PB06 (Q124 rewrite): `item` (a file / folder of the project) was renamed. Every editable
 * function whose file is it or inside it follows: a field / post function keeps
 * its id and reads / writes the new path; an SDF map, material, post pass or VFX module function (its id comes
 * from the file name) becomes the function of the new file, keeping its editor text, unsaved edits and place in the
 * switcher. The Code tab then loads the new file; Save writes it (no refusal, no re-creation
 * under the old name). The caller checked `functionRenameProblem` first (a new path the sketch
 * IPC could not load never gets here).
 */
export function followRenamedFunctions(
  registry: FunctionRegistry,
  sessions: FunctionSessions,
  item: RenamedItem,
): FollowedFunction[] {
  const out: FollowedFunction[] = [];
  for (const fn of [...registry.fns]) {
    const from = `${fn.sketch}/${fn.file}`;
    const to = renamedPath(from, item);
    if (to === null) continue;
    if (fileIsIdentity(fn.id)) {
      const next = renamedFileFunction(fn.id, to);
      if (next === null) continue;
      if (registry.fns.some((f) => f.id === next.id)) unregisterFunctionRegistry(registry, fn.id);
      else replaceFunctionRegistry(registry, fn.id, next);
      renamedFunctionSessions(sessions, fn.id, next.id);
      out.push({ id: next.id, was: fn.id, label: next.label, from, to });
    } else {
      const [sketch, file] = to.split('/');
      if (sketch === undefined || file === undefined) continue;
      retargetFunctionRegistry(registry, fn.id, sketch, file);
      out.push({ id: fn.id, was: fn.id, label: fn.label, from, to });
    }
  }
  return out;
}

/** Register the fixed function with its mapped file; a clash with another file falls back to the default. */
function registerFixed(registry: FunctionRegistry, fn: EditableFunction): void {
  try {
    registerFunctionRegistry(registry, mappedFunction(fn));
  } catch (e) {
    if (mappedFunction(fn) === fn) throw e;
    console.warn(
      `[functions] ${fn.id}: the project's file map is not usable, using the default`,
      e,
    );
    registerFunctionRegistry(registry, fn);
  }
}

/**
 * The path each fixed function (field / post) uses now, `<sketch>/<file>`: what
 * a Rename sends main so it can write the moved ones into the map. The SDF map, material and VFX
 * module functions (their file is their identity) and the free-particles function (no map) are not in it.
 */
export function fixedFunctionFiles(registry: FunctionRegistry): FunctionFiles {
  const out: FunctionFiles = {};
  for (const f of registry.fns)
    if (!fileIsIdentity(f.id) && f.id !== FREE_PARTICLES_FUNCTION_ID)
      out[f.id] = `${f.sketch}/${f.file}`;
  return out;
}

let registry: FunctionRegistry | null = null;
let sessions: FunctionSessions | null = null;

type FreeFunction = {
  apply?: (text: string) => Promise<ApplyOutcome> | undefined;
  defaultText: () => string;
  route?: FunctionRoute;
};

/** A new registry holding every fixed function (the app-wide one is `getFunctionRegistry`). */
export function createAppFunctionRegistry(free: FreeFunction): FunctionRegistry {
  const route = free.route;
  const fresh = createFunctionRegistry();
  const freeFn = freeParticlesFunction(free.apply ?? (() => undefined), free.defaultText);
  registerFunctionRegistry(
    fresh,
    route ? { ...freeFn, apply: (text) => route(FREE_PARTICLES_FUNCTION_ID, text) } : freeFn,
  );
  registerFixed(fresh, fieldFunction(undefined, route));
  registerFixed(fresh, postGradeFunction(route));
  registerFixed(fresh, postFullPassFunction(route));
  return fresh;
}

/**
 * The app-wide registry. First use registers the stage-1 function (`free.apply` = the Engine's
 * apply controller) and the fixed functions; later calls return the same registry. With
 * `free.route` EVERY function applies through it instead (the UI: the engine-side dispatch over
 * the protocol, host/engine-service.ts).
 */
export function getFunctionRegistry(free?: FreeFunction): FunctionRegistry {
  if (!registry) {
    if (!free) throw new Error('getFunctionRegistry: first call must supply the stage-1 function');
    registry = createAppFunctionRegistry(free);
  }
  return registry;
}

/** The app-wide registry when the page has built it already (null before: nothing to list). */
export function peekFunctionRegistry(): FunctionRegistry | null {
  return registry;
}

export function getFunctionSessions(): FunctionSessions {
  sessions ??= createFunctionSessions(FREE_PARTICLES_FUNCTION_ID);
  return sessions;
}
