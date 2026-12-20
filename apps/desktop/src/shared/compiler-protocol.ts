import type { CompileOptions, CompileResult } from '@render-riff/shader-compiler-wasm/types';

/** The only data the renderer sends: which fragment, its text, and a revision. */
export interface CompileRequest {
  sketchPath: string;
  fragmentId: string;
  code: string;
  revision: number;
}

export interface CompileTiming {
  /** WASM conversion time inside the utility process. */
  convertMs: number;
  /** main -> utility -> main round trip (includes convertMs). */
  utilityRoundTripMs: number;
  /** renderer -> main -> renderer round trip (includes the two above). Filled by preload. */
  ipcRoundTripMs: number;
}

export interface CompileResponse {
  sketchPath: string;
  fragmentId: string;
  revision: number;
  /** null iff `hostError` is set (utility crashed / unavailable). */
  result: CompileResult | null;
  /** Host-level failure reported as a diagnostic instead of a hang. */
  hostError: string | null;
  timing: CompileTiming;
  /** How many times the WASM module was loaded in the utility (stays 1). */
  wasmLoads: number;
}

/** main -> utility. */
export interface UtilityRequest {
  id: number;
  fragmentId: string;
  code: string;
}

/** utility -> main. */
export type UtilityMessage =
  | { type: 'ready'; wasmLoads: number }
  | { type: 'result'; id: number; result: CompileResult; convertMs: number; wasmLoads: number }
  | { type: 'error'; id: number; message: string };

export function isCompileRequest(v: unknown): v is CompileRequest {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o['sketchPath'] === 'string' &&
    typeof o['fragmentId'] === 'string' &&
    typeof o['code'] === 'string' &&
    typeof o['revision'] === 'number' &&
    Number.isInteger(o['revision'])
  );
}

/**
 * Fragment id of a stage-3 VFX lane's editable `update` (T304). Requests with this id are
 * compiled with the `vfxUpdate` template; every other id (stage 1: `acceleration`) keeps the
 * particle template, called exactly as before (no options).
 */
export const VFX_UPDATE_FRAGMENT_ID = 'update';

/** Fragment id of the stage-3 3D grid field's editable `fieldUpdate` (T308, `fieldUpdate` template). */
export const FIELD_UPDATE_FRAGMENT_ID = 'fieldUpdate';

/** Fragment id of the stage-4 `grade` slot (T401, `fragmentGrade` template). */
export const GRADE_FRAGMENT_ID = 'grade';

/** Fragment id of a stage-4 whole fragment-shader pass (T401, `fragmentFull` template). */
export const FRAGMENT_PASS_FRAGMENT_ID = 'fragmentPass';

/** Fragment id of the scene meshes' `surface()` slot (T414, `fragmentSurface` template). */
export const SURFACE_FRAGMENT_ID = 'surface';

/** Fragment id of an SDF object's `map(p)` (T416, `fragmentSdf` template). */
export const SDF_MAP_FRAGMENT_ID = 'map';

export function compileOptionsFor(fragmentId: string): CompileOptions | undefined {
  if (fragmentId === VFX_UPDATE_FRAGMENT_ID) return { template: 'vfxUpdate' };
  if (fragmentId === FIELD_UPDATE_FRAGMENT_ID) return { template: 'fieldUpdate' };
  if (fragmentId === GRADE_FRAGMENT_ID) return { template: 'fragmentGrade' };
  if (fragmentId === FRAGMENT_PASS_FRAGMENT_ID) return { template: 'fragmentFull' };
  if (fragmentId === SURFACE_FRAGMENT_ID) return { template: 'fragmentSurface' };
  if (fragmentId === SDF_MAP_FRAGMENT_ID) return { template: 'fragmentSdf' };
  return undefined;
}
