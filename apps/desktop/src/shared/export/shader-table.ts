/**
 * F6-3 (plan f6-export, "シェーダーの表"): the keys and the shape of the export's shader table
 * (`shaders.json`). The output window records every compile request it sends and its result
 * (`renderer/src/host/engine-service/compile-record.ts`); the export asks for the table with the
 * engine request `export.shaders`. The web player computes the same key from the request it would
 * send and reads the WGSL instead of compiling (it has no GLSL compiler).
 *
 * Key: `<kind>/<id>/<sha256 of code>`.
 * - `slot`: a template compile (stage-1 `acceleration`, `fieldUpdate`, `grade`, `fragmentPass`,
 *   SDF `map`, `material.<name>`, `post.<name>`, and the variants of `../shader-variant`:
 *   `sdfMaterial:<map>:<material>`, `tex:<id>`); id = the fragment id.
 * - `vfxModule`: a custom VFX module file (`vfxModule:<stack entry id>`); id = the stack entry id.
 * - `vfxExpr`: a param expression (G2b, compile id `xp_<module>_<param>`, sent as a module).
 *   A custom module whose stack entry id starts with `xp_` is read as an expression too (the
 *   collision G2b names); the key stays distinct from the other kinds either way.
 */
import type {
  Diagnostic,
  MapEntry,
  MaterialDeclaration,
  PostDeclaration,
  VfxModuleDiagnostic,
  VfxModuleResult,
} from '@render-riff/shader-compiler-wasm/types';

export const EXPORT_SHADERS_FILE = 'shaders.json';

export type ShaderKind = 'slot' | 'vfxModule' | 'vfxExpr';

const VFX_MODULE_PREFIX = 'vfxModule:';
const EXPR_PREFIX = 'xp_';

/** The kind and id part of a compile request's key. */
export function shaderTargetOf(fragmentId: string): { kind: ShaderKind; id: string } {
  if (!fragmentId.startsWith(VFX_MODULE_PREFIX)) return { kind: 'slot', id: fragmentId };
  const id = fragmentId.slice(VFX_MODULE_PREFIX.length);
  return { kind: id.startsWith(EXPR_PREFIX) ? 'vfxExpr' : 'vfxModule', id };
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The table key of a compile request (`<kind>/<id>/<sha256 of code>`). */
export async function shaderKey(req: { fragmentId: string; code: string }): Promise<string> {
  const { kind, id } = shaderTargetOf(req.fragmentId);
  return `${kind}/${id}/${await sha256Hex(req.code)}`;
}

/**
 * One compiled shader. `vfxModule` (module / expression kinds) carries the declaration and args;
 * `material` (`material.<name>`, M2e) and `post` (`post.<name>`, G5P7: also what it reads) the file's
 * params with their offsets (absent in older exports).
 */
export type ShaderTableEntry = {
  kind: ShaderKind;
  id: string;
  /** The request's `sketchPath` (`<sketch>/<file>` for file-backed slots). */
  source: string;
  /** The compiled shader text the player's renderer takes (what the compiler returned). */
  text: string;
  map: readonly MapEntry[];
  vfxModule?: VfxModuleResult;
  material?: MaterialDeclaration;
  post?: PostDeclaration;
};

/**
 * Why the export must not ship the table as it is:
 * - `compile-failed`: the latest compile of a target failed (the output still runs an older one).
 * - `not-applied`: the function's file on disk differs from the text the output runs (unsaved in
 *   the output, or saved but not applied), or cannot be read.
 * - `image` (M4X): the output cannot draw an image of a material that is used (missing, broken).
 */
export type ShaderProblem =
  | {
      type: 'compile-failed';
      kind: ShaderKind;
      id: string;
      source: string;
      message: string;
      diagnostics: readonly (Diagnostic | VfxModuleDiagnostic)[];
    }
  | { type: 'not-applied'; functionId: string; file: string; message: string }
  | { type: 'image'; material: string; file: string; message: string };

export type ExportShaders = {
  /** key -> compiled shader, for what the output runs now. */
  table: Record<string, ShaderTableEntry>;
  problems: ShaderProblem[];
};
