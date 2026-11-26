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
 * Adding a function (e.g. the 3D grid's `fieldUpdate`, T308): build an `EditableFunction` and
 * `getFunctionRegistry().register(...)`; the switcher, shortcut, per-function files, unsaved-edit
 * keeping and diagnostics need nothing else.
 */
import { effectForLane } from '@render-riff/vfx';
import type { ApplyOutcome } from '../../live/apply-controller';
import type { SketchApi } from '../../../../shared/preload-api';
import { applyLaneUpdate, seedLaneSource } from '../../stage3/vfx/active-layer';
import { appLaneConfig } from '../../stage3/vfx/vfx-layer';
import { FunctionRegistry, type EditableFunction, type FunctionApplyResult } from './registry';
import { FunctionSessions } from './sessions';

export const FREE_PARTICLES_FUNCTION_ID = 'free-particles.acceleration';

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

export function laneFunction(laneId: string, name: string, defaultText: string): EditableFunction {
  return {
    id: laneFunctionId(laneId),
    label: `${name} · update`,
    group: 'VFX lane',
    sketch: laneSketch(laneId),
    file: 'update.glsl',
    defaultText: () => defaultText,
    apply: async (text) => toResult(await applyLaneUpdate(laneId, text)),
  };
}

/** One function per configured lane. */
export function laneFunctions(config = appLaneConfig()): EditableFunction[] {
  return config.lanes.map((entry) => {
    const e = effectForLane(entry);
    return laneFunction(e.def.id, e.def.name, e.def.update.source);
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
 * The app-wide registry. First use registers the stage-1 function (`freeApply` = the Engine's
 * apply controller) and the lane functions; later calls return the same registry.
 */
export function getFunctionRegistry(free?: {
  apply: (text: string) => Promise<ApplyOutcome> | undefined;
  defaultText: () => string;
}): FunctionRegistry {
  if (!registry) {
    if (!free) throw new Error('getFunctionRegistry: first call must supply the stage-1 function');
    registry = new FunctionRegistry();
    registry.register(freeParticlesFunction(free.apply, free.defaultText));
    for (const fn of laneFunctions()) registry.register(fn);
  }
  return registry;
}

export function getFunctionSessions(): FunctionSessions {
  sessions ??= new FunctionSessions(FREE_PARTICLES_FUNCTION_ID);
  return sessions;
}
