/**
 * M4S: the errors of a (map file, material file) compile, sorted into the two files. Each error goes
 * to the file it is in and names the other one, because by itself the file compiles. One without a
 * place in either is the material's: without the material the SDF object draws. M4X: a map file
 * compiled for the images of a material without GLSL (`shader` null) has all of them. Pure.
 */
import type { CompileResult } from '@render-riff/shader-compiler-wasm/types';
import { MATERIALS_DIR, SDF_MAP_SKETCH } from '@render-riff/scene';
import { SDF_MAP_FRAGMENT_ID } from '../../../shared/compiler-protocol';
import { lineColAt } from '../../../shared/line-col';
import type { EditorDiagnostic } from '../editor/diagnostics';
import type { ApplyResult } from '../engine/engine';
import { fromCompilerDiagnostic } from '../functions/diagnostics';
import { materialFunctionId } from '../functions/function-table';
import { webGpuDiagnostics } from '../live/apply-controller';

/** The two files of a pair and the texts that were compiled. */
export type PairSource = {
  map: string;
  mapText: string;
  /** Null: the map file alone, compiled for the images of a material. */
  shader: string | null;
  shaderText: string;
};
/** What is said about each file. */
export type PairErrors = { map: EditorDiagnostic[]; shader: EditorDiagnostic[] };

export const NO_PAIR_ERRORS: PairErrors = { map: [], shader: [] };

const mapPath = (s: PairSource) => `sketches/${SDF_MAP_SKETCH}/${s.map}`;
const shaderPath = (s: PairSource) =>
  s.shader === null ? "a material's textures" : `${MATERIALS_DIR}/${s.shader}`;
const pathOf = (s: PairSource) => (s.shader === null ? mapPath(s) : shaderPath(s));
const shaderId = (s: PairSource) =>
  s.shader === null ? SDF_MAP_FRAGMENT_ID : materialFunctionId(s.shader);

const placed = (d: EditorDiagnostic, text: string, other: string): EditorDiagnostic => ({
  ...d,
  message: `${d.message} (together with ${other})`,
  ...(d.range ? { position: lineColAt(text, d.range.from) } : {}),
});
const inMap = (s: PairSource, d: EditorDiagnostic) => placed(d, s.mapText, shaderPath(s));
const inShader = (s: PairSource, d: EditorDiagnostic) => placed(d, s.shaderText, mapPath(s));

/** `d` in the file it is said about when it is not known to be in the map file. */
const elsewhere = (s: PairSource, d: EditorDiagnostic): PairErrors =>
  s.shader === null ? { map: [inMap(s, d)], shader: [] } : { map: [], shader: [inShader(s, d)] };

/** The compiler's errors (no WGSL). */
export function pairCompileErrors(s: PairSource, r: CompileResult): PairErrors {
  const out: PairErrors = { map: [], shader: [] };
  for (const d of r.diagnostics)
    if (d.location?.fragmentId === SDF_MAP_FRAGMENT_ID)
      out.map.push(inMap(s, fromCompilerDiagnostic(d, mapPath(s), SDF_MAP_FRAGMENT_ID)));
    else {
      const { map, shader } = elsewhere(s, fromCompilerDiagnostic(d, pathOf(s), shaderId(s)));
      out.map.push(...map);
      out.shader.push(...shader);
    }
  return r.diagnostics.length > 0 ? out : pairHostError(s, 'Write', 'no WGSL produced');
}

/** An error that is in no text. */
export const pairHostError = (
  s: PairSource,
  stage: EditorDiagnostic['stage'],
  message: string,
): PairErrors => elsewhere(s, { path: pathOf(s), stage, message, range: null });

/** The GPU's errors for the compiled WGSL. */
export function pairGpuErrors(
  s: PairSource,
  r: Pick<ApplyResult, 'messages' | 'pipelineError'>,
  compiled: { wgsl: string; map: CompileResult['map'] },
): PairErrors {
  const out: PairErrors = { map: [], shader: [] };
  const all = webGpuDiagnostics(r, compiled, pathOf(s), shaderId(s));
  // the same list, with the ranges that are in the map file
  webGpuDiagnostics(r, compiled, mapPath(s), SDF_MAP_FRAGMENT_ID).forEach((d, i) => {
    if (d.range || s.shader === null) out.map.push(inMap(s, d));
    else out.shader.push(inShader(s, all[i]!));
  });
  return all.length > 0 ? out : pairHostError(s, 'WebGPU', 'pipeline failed');
}
