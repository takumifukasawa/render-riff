/**
 * The app's editable functions (T309), registered once on the app-wide `FunctionRegistry`:
 *
 * - `free-particles.acceleration`: stage 1's particle `acceleration(position, velocity, time)`,
 *   the editable function of the free-particles lane (template kind `particle`, fragment
 *   `acceleration`); file `sketches/default/acceleration.glsl` (unchanged since stage 1); applied
 *   through the stage-1 apply controller into the Engine.
 * - one `vfx.<lane>.update` per lane of the lane config (`stage3/vfx/lanes.config.json`),
 *   file `sketches/vfx-<lane>/update.glsl`; applied through the stage-3 layer
 *   (`stage3/vfx/active-layer.ts`), queued while the stage-3 view is closed.
 *
 * - `field.fieldUpdate`: the 3D grid field's cell update (`sketches/field/fieldUpdate.glsl`),
 *   applied through the stage-3 field pass (T309i).
 *
 * - `post.grade` / `post.fullpass` (T409): the post chain's `grade(color, uv)` slot and the whole
 *   fragment-shader pass (`sketches/post/grade.glsl`, `fullpass.glsl`), applied on the engine side
 *   through the host's user pipelines (host/user-passes.ts); no stage-3 view needed.
 *
 * - `scene.surface` (T414): the scene meshes' `surface()` material slot
 *   (`sketches/materials/surface.glsl`), applied on the engine side like the post functions.
 *
 * - `sdf.<name>` (T416): one per SDF map file the scene references (`sketches/sdf/<name>.glsl`,
 *   fragment id `map`): registered by the editor when the scene document references the file
 *   (`syncSdfMapFunctions`), applied on the engine side (host/sdf-maps.ts).
 *
 * Adding a function: build an `EditableFunction` and
 * `getFunctionRegistry().register(...)`; the switcher, shortcut, per-function files, unsaved-edit
 * keeping and diagnostics need nothing else.
 */
import { DEFAULT_FIELD_UPDATE } from '@render-riff/field';
import {
  DEFAULT_FULL_PASS_GLSL,
  DEFAULT_GRADE_GLSL,
  DEFAULT_SDF_MAP_GLSL,
  DEFAULT_SURFACE_GLSL,
} from '@render-riff/render-graph/standard';
import { isSdfMapFile, SDF_MAP_SKETCH } from '@render-riff/scene';
import { effectForLane } from '@render-riff/vfx';
import { sanitizeFunctionFiles, type FunctionFiles } from '../../../../shared/function-files';
import {
  renamedPath,
  sdfMapOfPath,
  type RenamedItem,
} from '../../../../shared/project-rename-refs';
import type { ApplyOutcome } from '../../live/apply-controller';
import { appLaneConfig } from '../../stage3/vfx/lane-config';
import {
  FunctionRegistry,
  type EditableFunction,
  type FunctionApplyResult,
  createFunctionRegistry,
  registerFunctionRegistry,
  replaceFunctionRegistry,
  retargetFunctionRegistry,
  unregisterFunctionRegistry,
} from './registry';
import { FunctionSessions, createFunctionSessions, renamedFunctionSessions } from './sessions';

export const FREE_PARTICLES_FUNCTION_ID = 'free-particles.acceleration';

export const FIELD_FUNCTION_ID = 'field.fieldUpdate';

export const POST_GRADE_FUNCTION_ID = 'post.grade';

export const POST_FULLPASS_FUNCTION_ID = 'post.fullpass';

/** T414: the scene meshes' `surface()` material slot. */
export const SCENE_SURFACE_FUNCTION_ID = 'scene.surface';

/** T416: the function id of an SDF map file (`sphere.glsl` -> `sdf.sphere`). */
export const sdfMapFunctionId = (file: string): string => `sdf.${file.replace(/\.glsl$/, '')}`;
/** The map file of an `sdf.<name>` function id (null = not one). */
export function sdfMapFileOf(id: string): string | null {
  if (!id.startsWith('sdf.')) return null;
  const file = `${id.slice('sdf.'.length)}.glsl`;
  return isSdfMapFile(file) ? file : null;
}

export const laneFunctionId = (laneId: string): string => `vfx.${laneId}.update`;
/** Sketch directory of a lane's `update` file. */
export const laneSketch = (laneId: string): string => `vfx-${laneId}`;

export const toResult = (o: ApplyOutcome | null): FunctionApplyResult =>
  o === null
    ? { status: 'queued', diagnostics: null }
    : { status: o.status, diagnostics: o.diagnostics };

const QUEUED = async (): Promise<FunctionApplyResult> => ({ status: 'queued', diagnostics: null });

/** The stage-1 function; `apply` is the Engine's apply controller (created by the app). */
export function freeParticlesFunction(
  apply: (text: string) => Promise<ApplyOutcome> | undefined,
  defaultText: () => string,
): EditableFunction {
  return {
    id: FREE_PARTICLES_FUNCTION_ID,
    label: 'Free particles · acceleration',
    group: 'Stage 1',
    sketch: 'default',
    file: 'acceleration.glsl',
    defaultText,
    apply: async (text) => toResult((await apply(text)) ?? null),
  };
}

/**
 * Routes an apply to the engine side (UI registry: the `function.apply` protocol request; on the
 * output side and in unit tests `stage3/function-apply.ts` `directRoute`). Absent = queued: this
 * module never reaches the engine side itself (the editor window imports it, T411).
 */
export type FunctionRoute = (id: string, text: string) => Promise<FunctionApplyResult>;

export function laneFunction(
  laneId: string,
  name: string,
  defaultText: string,
  route?: FunctionRoute,
): EditableFunction {
  const id = laneFunctionId(laneId);
  return {
    id,
    label: `${name} · update`,
    group: 'VFX lane',
    sketch: laneSketch(laneId),
    file: 'update.glsl',
    defaultText: () => defaultText,
    apply: route ? (text) => route(id, text) : QUEUED,
  };
}

/**
 * The 3D grid field's `fieldUpdate` (T308): `sketches/field/fieldUpdate.glsl`, compile kind
 * `fieldUpdate` (fragment id `fieldUpdate`), applied through the stage-3 field pass
 * (`stage3/field/active-field.ts`, queued while the view is closed).
 */
export function fieldFunction(
  defaultText: string = DEFAULT_FIELD_UPDATE,
  route?: FunctionRoute,
): EditableFunction {
  return {
    id: FIELD_FUNCTION_ID,
    label: 'Field · fieldUpdate',
    group: 'Field',
    sketch: 'field',
    file: 'fieldUpdate.glsl',
    defaultText: () => defaultText,
    apply: route ? (text) => route(FIELD_FUNCTION_ID, text) : QUEUED,
  };
}

/** The post chain's `grade()` slot (T409): `sketches/post/grade.glsl`, fragment id `grade`. */
export function postGradeFunction(route?: FunctionRoute): EditableFunction {
  return {
    id: POST_GRADE_FUNCTION_ID,
    label: 'Post · grade',
    group: 'Post',
    sketch: 'post',
    file: 'grade.glsl',
    defaultText: () => DEFAULT_GRADE_GLSL,
    apply: route ? (text) => route(POST_GRADE_FUNCTION_ID, text) : QUEUED,
  };
}

/** The full fragment-shader pass (T409): `sketches/post/fullpass.glsl`, fragment id `fragmentPass`. */
export function postFullPassFunction(route?: FunctionRoute): EditableFunction {
  return {
    id: POST_FULLPASS_FUNCTION_ID,
    label: 'Post · full fragment pass',
    group: 'Post',
    sketch: 'post',
    file: 'fullpass.glsl',
    defaultText: () => DEFAULT_FULL_PASS_GLSL,
    apply: route ? (text) => route(POST_FULLPASS_FUNCTION_ID, text) : QUEUED,
  };
}

/**
 * The scene meshes' `surface()` material slot (T414): `sketches/materials/surface.glsl`, fragment
 * id `surface` (template `fragmentSurface`), applied on the engine side (host/user-passes.ts).
 */
export function sceneSurfaceFunction(route?: FunctionRoute): EditableFunction {
  return {
    id: SCENE_SURFACE_FUNCTION_ID,
    label: 'Scene · surface',
    group: 'Scene',
    sketch: 'materials',
    file: 'surface.glsl',
    defaultText: () => DEFAULT_SURFACE_GLSL,
    apply: route ? (text) => route(SCENE_SURFACE_FUNCTION_ID, text) : QUEUED,
  };
}

/**
 * An SDF object's `map(p)` file (T416): `sketches/sdf/<file>`, fragment id `map` (template
 * `fragmentSdf`), applied on the engine side (host/sdf-maps.ts). New files start from
 * `DEFAULT_SDF_MAP_GLSL` (a sphere).
 */
export function sdfMapFunction(file: string, route?: FunctionRoute): EditableFunction {
  const id = sdfMapFunctionId(file);
  return {
    id,
    label: `SDF · ${file.replace(/\.glsl$/, '')}`,
    group: 'SDF',
    sketch: SDF_MAP_SKETCH,
    file,
    defaultText: () => DEFAULT_SDF_MAP_GLSL,
    apply: route ? (text) => route(id, text) : QUEUED,
  };
}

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

/** A function whose file followed a rename of the Project panel (for the status / Console). */
export type FollowedFunction = { id: string; label: string; from: string; to: string };

/**
 * PB06 (Q124 rewrite): `item` (a file / folder of the project) was renamed. Every editable
 * function whose file is it or inside it follows: a lane / field / post / material function keeps
 * its id and reads / writes the new path; an SDF map function (its id comes from the file name)
 * becomes the function of the new file, keeping its editor text, unsaved edits and place in the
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
    if (fn.id.startsWith('sdf.')) {
      const file = sdfMapOfPath(to);
      if (file === null) continue;
      const next = sdfMapFunction(file, sdfRoute);
      if (registry.fns.some((f) => f.id === next.id)) unregisterFunctionRegistry(registry, fn.id);
      else replaceFunctionRegistry(registry, fn.id, next);
      renamedFunctionSessions(sessions, fn.id, next.id);
      out.push({ id: next.id, label: next.label, from, to });
    } else {
      const [sketch, file] = to.split('/');
      if (sketch === undefined || file === undefined) continue;
      retargetFunctionRegistry(registry, fn.id, sketch, file);
      out.push({ id: fn.id, label: fn.label, from, to });
    }
  }
  return out;
}

/**
 * PB07 (Q130): the project's function file map (`settings.functionFiles`, read by main). A fixed
 * function (lane / field / post / material) listed here uses that file instead of its built-in
 * path. Set once per window before the functions are built (the editor's boot, the stage-3
 * loaders); a function without an entry keeps its default, so an older project is unchanged.
 */
let functionFiles: FunctionFiles = {};

export function setFunctionFiles(raw: unknown): void {
  functionFiles = sanitizeFunctionFiles(raw);
}

/** `fn` reading / writing the file the project map gives it (`fn` itself when the map has no usable entry for it). */
export function mappedFunction(fn: EditableFunction): EditableFunction {
  const path = functionFiles[fn.id];
  if (path === undefined) return fn;
  const [sketch, file] = path.split('/');
  return sketch === undefined || file === undefined ? fn : { ...fn, sketch, file };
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
 * The path each fixed function (lane / field / post / material) uses now, `<sketch>/<file>`: what
 * a Rename sends main so it can write the moved ones into the map. The SDF map functions (their
 * file is their identity) and the free-particles function (no map) are not in it.
 */
export function fixedFunctionFiles(registry: FunctionRegistry): FunctionFiles {
  const out: FunctionFiles = {};
  for (const f of registry.fns)
    if (!f.id.startsWith('sdf.') && f.id !== FREE_PARTICLES_FUNCTION_ID)
      out[f.id] = `${f.sketch}/${f.file}`;
  return out;
}

/** One function per configured lane (with its mapped file). */
export function laneFunctions(config = appLaneConfig(), route?: FunctionRoute): EditableFunction[] {
  return config.lanes.map((entry) => {
    const e = effectForLane(entry);
    return mappedFunction(laneFunction(e.def.id, e.def.name, e.def.update.source, route));
  });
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
  for (const entry of appLaneConfig().lanes) {
    const e = effectForLane(entry);
    registerFixed(fresh, laneFunction(e.def.id, e.def.name, e.def.update.source, route));
  }
  registerFixed(fresh, fieldFunction(undefined, route));
  registerFixed(fresh, postGradeFunction(route));
  registerFixed(fresh, postFullPassFunction(route));
  registerFixed(fresh, sceneSurfaceFunction(route));
  return fresh;
}

/**
 * The app-wide registry. First use registers the stage-1 function (`free.apply` = the Engine's
 * apply controller) and the lane functions; later calls return the same registry. With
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
