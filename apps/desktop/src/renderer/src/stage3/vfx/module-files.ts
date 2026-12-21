/**
 * G2a (decision 0043 "Custom module file"): an effect's custom module files `vfx/<name>.glsl`
 * are read through the sketch file API (main watches them from the first load) and compiled by
 * the compiler utility (`vfxModule:<stack entry id>` requests, `compileVfxModule`). The result is
 * the `CustomModules` map `checkEffectDoc` / `parseEffectFile` / the lane rebuild take.
 */
import {
  VFX_EFFECTS_DIR,
  customModuleRefs,
  loadCustomModules,
  type CompiledVfxModule,
  type CustomModules,
} from '@render-riff/vfx';
import {
  VFX_MODULE_FRAGMENT_PREFIX,
  type CompileRequest,
  type CompileResponse,
} from '../../../../shared/compiler-protocol';
import type { SketchApi } from '../../../../shared/preload-api';

export type ModuleCompiler = (id: string, source: string) => Promise<CompiledVfxModule>;

export type EffectModulesLoader = (
  doc: unknown,
) => Promise<{ modules: CustomModules; errors: string[] }>;

/** `compileVfxModule` through the compiler utility (`compile` = the preload's compile). */
export function moduleCompilerOf(
  compile: ((req: CompileRequest) => Promise<CompileResponse>) | null | undefined,
): ModuleCompiler | null {
  if (!compile) return null;
  let revision = 0;
  return async (id, code) => {
    const res = await compile({
      sketchPath: VFX_EFFECTS_DIR,
      fragmentId: `${VFX_MODULE_FRAGMENT_PREFIX}${id}`,
      code,
      revision: ++revision,
    });
    if (!res.vfxModule) throw new Error(res.hostError ?? 'the compiler returned no module result');
    return res.vfxModule;
  };
}

/** The output window's compiler (null in the editor window and in unit tests). */
export function defaultModuleCompiler(): ModuleCompiler | null {
  const c = typeof window === 'undefined' ? undefined : window.api?.compiler;
  return moduleCompilerOf(c ? (req) => c.compile(req) : null);
}

/** Read + compile the module files an effect document names (none: no IPC at all). */
export function effectModulesLoader(
  load: SketchApi['load'],
  compiler: ModuleCompiler | null = defaultModuleCompiler(),
): EffectModulesLoader {
  return async (doc) => {
    const refs = customModuleRefs(doc);
    if (refs.length === 0) return { modules: new Map(), errors: [] };
    if (!compiler)
      return {
        modules: new Map(),
        errors: refs.map((r) => `${VFX_EFFECTS_DIR}/${r.path}: no shader compiler in this window`),
      };
    return loadCustomModules(doc, (path) => load(VFX_EFFECTS_DIR, path), compiler);
  };
}

/** Whether effect document `doc` names module file `file` (a name inside `vfx/`). */
export function effectUsesModuleFile(doc: unknown, file: string): boolean {
  return customModuleRefs(doc).some((r) => r.path === file);
}
