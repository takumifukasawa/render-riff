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
 * Adding a function: build an `EditableFunction` and
 * `getFunctionRegistry().register(...)`; the switcher, shortcut, per-function files, unsaved-edit
 * keeping and diagnostics need nothing else.
 */
import { DEFAULT_FIELD_UPDATE } from '@render-riff/field';
import { DEFAULT_FULL_PASS_GLSL, DEFAULT_GRADE_GLSL } from '@render-riff/render-graph/standard';
import { effectForLane } from '@render-riff/vfx';
import type { ApplyOutcome } from '../../live/apply-controller';
import type { SketchApi } from '../../../../shared/preload-api';
import { applyLaneUpdate, seedLaneSource } from '../../stage3/vfx/active-layer';
import { applyFieldUpdate, seedFieldSource } from '../../stage3/field/active-field';
import { appLaneConfig } from '../../stage3/vfx/vfx-layer';
import { FunctionRegistry, type EditableFunction, type FunctionApplyResult } from './registry';
import { FunctionSessions } from './sessions';

export const FREE_PARTICLES_FUNCTION_ID = 'free-particles.acceleration';

export const FIELD_FUNCTION_ID = 'field.fieldUpdate';

export const POST_GRADE_FUNCTION_ID = 'post.grade';

export const POST_FULLPASS_FUNCTION_ID = 'post.fullpass';

export const laneFunctionId = (laneId: string): string => `vfx.${laneId}.update`;
/** Sketch directory of a lane's `update` file. */
export const laneSketch = (laneId: string): string => `vfx-${laneId}`;

const toResult = (o: ApplyOutcome | null): FunctionApplyResult =>
  o === null
    ? { status: 'queued', diagnostics: null }
    : { status: o.status, diagnostics: o.diagnostics };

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
 * Routes an apply to the engine side (UI registry: the `function.apply` protocol request). Absent
 * = apply in this module directly (the engine side, and the unit tests).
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
    apply: route
      ? (text) => route(id, text)
      : async (text) => toResult(await applyLaneUpdate(laneId, text)),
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
    apply: route
      ? (text) => route(FIELD_FUNCTION_ID, text)
      : async (text) => toResult(await applyFieldUpdate(text)),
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
    apply: route
      ? (text) => route(POST_GRADE_FUNCTION_ID, text)
      : async () => ({ status: 'queued', diagnostics: null }),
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
    apply: route
      ? (text) => route(POST_FULLPASS_FUNCTION_ID, text)
      : async () => ({ status: 'queued', diagnostics: null }),
  };
}

/** Read the saved `fieldUpdate.glsl` (created from the default when missing) for the open view. */
export async function loadFieldSource(api: SketchApi | undefined) {
  if (!api) return;
  const fn = fieldFunction();
  try {
    seedFieldSource(await api.load(fn.sketch, fn.file, fn.defaultText()));
  } catch (e) {
    console.warn(`[functions] cannot load ${fn.sketch}/${fn.file}:`, e);
  }
}

/** One function per configured lane. */
export function laneFunctions(config = appLaneConfig(), route?: FunctionRoute): EditableFunction[] {
  return config.lanes.map((entry) => {
    const e = effectForLane(entry);
    return laneFunction(e.def.id, e.def.name, e.def.update.source, route);
  });
}

/**
 * Read every lane's saved `update.glsl` (created from the effect default when missing) and hand it
 * to the running layer, so a saved lane edit is live as soon as the stage-3 view opens.
 */
export async function loadLaneSources(api: SketchApi | undefined, config = appLaneConfig()) {
  if (!api) return;
  await Promise.all(
    laneFunctions(config).map(async (fn) => {
      try {
        const id = fn.id.slice('vfx.'.length, -'.update'.length);
        seedLaneSource(id, await api.load(fn.sketch, fn.file, fn.defaultText()));
      } catch (e) {
        console.warn(`[functions] cannot load ${fn.sketch}/${fn.file}:`, e);
      }
    }),
  );
}

let registry: FunctionRegistry | null = null;
let sessions: FunctionSessions | null = null;

/**
 * The app-wide registry. First use registers the stage-1 function (`free.apply` = the Engine's
 * apply controller) and the lane functions; later calls return the same registry. With
 * `free.route` EVERY function applies through it instead (the UI: the engine-side dispatch over
 * the protocol, host/engine-service.ts).
 */
export function getFunctionRegistry(free?: {
  apply?: (text: string) => Promise<ApplyOutcome> | undefined;
  defaultText: () => string;
  route?: FunctionRoute;
}): FunctionRegistry {
  if (!registry) {
    if (!free) throw new Error('getFunctionRegistry: first call must supply the stage-1 function');
    const route = free.route;
    registry = new FunctionRegistry();
    const freeFn = freeParticlesFunction(free.apply ?? (() => undefined), free.defaultText);
    registry.register(
      route ? { ...freeFn, apply: (text) => route(FREE_PARTICLES_FUNCTION_ID, text) } : freeFn,
    );
    for (const fn of laneFunctions(undefined, route)) registry.register(fn);
    registry.register(fieldFunction(undefined, route));
    registry.register(postGradeFunction(route));
    registry.register(postFullPassFunction(route));
  }
  return registry;
}

export function getFunctionSessions(): FunctionSessions {
  sessions ??= new FunctionSessions(FREE_PARTICLES_FUNCTION_ID);
  return sessions;
}
