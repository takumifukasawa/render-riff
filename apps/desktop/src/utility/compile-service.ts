import type { ShaderCompiler } from '@render-riff/shader-compiler-wasm';
import type { CompileResult, VfxModuleResult } from '@render-riff/shader-compiler-wasm/types';
import {
  compileOptionsFor,
  vfxModuleIdOf,
  type UtilityMessage,
  type UtilityRequest,
} from '../shared/compiler-protocol';

/** A module result in the `CompileResult` shape every compile response carries (G2a). */
function vfxModuleAsCompileResult(m: VfxModuleResult): CompileResult {
  return {
    ok: m.ok,
    wgsl: m.wgsl,
    map: m.map,
    diagnostics: m.diagnostics,
    assembledGlsl: '',
    fragments: [],
  };
}

/**
 * Pure core of the compiler utility process: loads the WASM exactly once (at
 * construction) and serves compile requests. `wasmLoads` is reported on every
 * result so reloads are observable.
 */
export function createCompileService(
  load: () => ShaderCompiler,
  now: () => number = () => performance.now(),
) {
  let wasmLoads = 0;
  const compiler = load();
  wasmLoads += 1;

  return {
    get wasmLoads(): number {
      return wasmLoads;
    },
    handle(req: UtilityRequest): UtilityMessage {
      const t0 = now();
      try {
        const moduleId = vfxModuleIdOf(req.fragmentId);
        if (moduleId !== null) {
          const vfxModule = compiler.compileVfxModule(moduleId, req.code);
          return {
            type: 'result',
            id: req.id,
            result: vfxModuleAsCompileResult(vfxModule),
            vfxModule,
            convertMs: now() - t0,
            wasmLoads,
          };
        }
        const opts = compileOptionsFor(req.fragmentId);
        const result = opts ? compiler.compile(req.code, opts) : compiler.compile(req.code);
        return { type: 'result', id: req.id, result, convertMs: now() - t0, wasmLoads };
      } catch (e) {
        return { type: 'error', id: req.id, message: e instanceof Error ? e.message : String(e) };
      }
    },
  };
}
