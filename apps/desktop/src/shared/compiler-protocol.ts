import type {
  CompileOptions,
  CompileResult,
  VfxModuleResult,
} from '@render-riff/shader-compiler-wasm/types';
import { shaderVariantOf, splitPairedCode } from './shader-variant';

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
  /** G2a: the full `compileVfxModule` result of a `vfxModule:<id>` request (`result` mirrors it). */
  vfxModule?: VfxModuleResult;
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
  | {
      type: 'result';
      id: number;
      result: CompileResult;
      convertMs: number;
      wasmLoads: number;
      vfxModule?: VfxModuleResult;
    }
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

/** Fragment id of the stage-3 3D grid field's editable `fieldUpdate` (T308, `fieldUpdate` template). */
export const FIELD_UPDATE_FRAGMENT_ID = 'fieldUpdate';

/** Fragment id of the stage-4 `grade` slot (T401, `fragmentGrade` template). */
export const GRADE_FRAGMENT_ID = 'grade';

/** Fragment id of a stage-4 whole fragment-shader pass (T401, `fragmentFull` template). */
export const FRAGMENT_PASS_FRAGMENT_ID = 'fragmentPass';

/** Fragment id of an SDF object's `map(p)` (T416, `fragmentSdf` template). */
export const SDF_MAP_FRAGMENT_ID = 'map';

/**
 * M2a: fragment ids `material.<name>` compile a material file (`fragmentMaterial` template). The
 * locations of the result carry the same id; `result.material` is the parsed declaration.
 */
export const MATERIAL_FRAGMENT_PREFIX = 'material.';

/**
 * G5P2: fragment ids `post.<shader name>` compile a post file (`fragmentPost` template), as
 * materials; `result.post` is the parsed declaration.
 */
export const POST_FRAGMENT_PREFIX = 'post.';

/**
 * G2a: fragment ids `vfxModule:<stack entry id>` compile a custom VFX module file with
 * `compileVfxModule(<id>, code)` (no template). The response's `vfxModule` holds the full result.
 */
export const VFX_MODULE_FRAGMENT_PREFIX = 'vfxModule:';

/** The stack entry id of a `vfxModule:<id>` fragment id, else null. */
export function vfxModuleIdOf(fragmentId: string): string | null {
  return fragmentId.startsWith(VFX_MODULE_FRAGMENT_PREFIX)
    ? fragmentId.slice(VFX_MODULE_FRAGMENT_PREFIX.length)
    : null;
}

export function compileOptionsFor(fragmentId: string): CompileOptions | undefined {
  if (fragmentId === FIELD_UPDATE_FRAGMENT_ID) return { template: 'fieldUpdate' };
  if (fragmentId === GRADE_FRAGMENT_ID) return { template: 'fragmentGrade' };
  if (fragmentId === FRAGMENT_PASS_FRAGMENT_ID) return { template: 'fragmentFull' };
  if (fragmentId === SDF_MAP_FRAGMENT_ID) return { template: 'fragmentSdf' };
  if (fragmentId.startsWith(MATERIAL_FRAGMENT_PREFIX))
    return { template: 'fragmentMaterial', fragmentId };
  if (fragmentId.startsWith(POST_FRAGMENT_PREFIX)) return { template: 'fragmentPost', fragmentId };
  return undefined;
}

/**
 * What the compiler is called with for a request: `compileOptionsFor`, and the variants of
 * shader-variant.ts (M4A: `tex:<id>`, `sdfMaterial:<map>:<material>`).
 */
export function compileCallFor(req: { fragmentId: string; code: string }): {
  code: string;
  options: CompileOptions | undefined;
} {
  const { fragmentId, textures, pair } = shaderVariantOf(req.fragmentId);
  let code = req.code;
  let options = compileOptionsFor(fragmentId);
  if (pair) {
    const files = splitPairedCode(req.code);
    code = files.map;
    options = {
      template: 'fragmentSdfMaterial',
      fragmentId: SDF_MAP_FRAGMENT_ID,
      material: { fragmentId: MATERIAL_FRAGMENT_PREFIX + pair.material, code: files.material },
    };
  }
  if (textures && !options) throw new Error(`fragment ${fragmentId} has no textured variant`);
  return { code, options: textures ? { ...options, textures } : options };
}
