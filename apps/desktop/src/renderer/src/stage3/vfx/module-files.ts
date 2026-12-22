/**
 * G2a (decision 0043 "Custom module file"): an effect's custom module files `vfx/<name>.glsl`
 * are read through the sketch file API (main watches them from the first load) and compiled by
 * the compiler utility (`vfxModule:<stack entry id>` requests, `compileVfxModule`). The result is
 * the `CustomModules` map `checkEffectDoc` / `parseEffectFile` / the lane rebuild take.
 */
import {
  VFX_EFFECTS_DIR,
  customModuleRefs,
  effectNeedsCompiler,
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
import type { EditorDiagnostic } from '../../editor/diagnostics';

export type ModuleCompiler = (id: string, source: string) => Promise<CompiledVfxModule>;

/** `override`: a module file's text to use instead of the saved one (an editor apply, G2a-2). */
export type EffectModulesLoader = (
  doc: unknown,
  override?: { file: string; text: string },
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

type Compile = (req: CompileRequest) => Promise<CompileResponse>;

/**
 * F6-3: the output engine service's recording compile (set once it exists), so module and
 * expression compiles land in the export's shader table like every other compile.
 */
let outputCompile: Compile | null = null;
export function setModuleCompile(compile: Compile | null): void {
  outputCompile = compile;
}

/**
 * The output window's compiler (null in the editor window and in unit tests): the engine
 * service's recording compile once set (looked up per call), else the preload's.
 */
export function defaultModuleCompiler(): ModuleCompiler | null {
  const c = typeof window === 'undefined' ? undefined : window.api?.compiler;
  if (!outputCompile && !c) return null;
  return moduleCompilerOf((req) => (outputCompile ?? ((r) => c!.compile(r)))(req));
}

/**
 * Read + compile the module files an effect document names and its `{expr}` param values (G2b);
 * none: no IPC at all.
 */
export function effectModulesLoader(
  load: SketchApi['load'],
  compiler: ModuleCompiler | null = defaultModuleCompiler(),
): EffectModulesLoader {
  return async (doc, override) => {
    if (!effectNeedsCompiler(doc)) return { modules: new Map(), errors: [] };
    if (!compiler) {
      const refs = customModuleRefs(doc);
      return {
        modules: new Map(),
        errors:
          refs.length > 0
            ? refs.map((r) => `${VFX_EFFECTS_DIR}/${r.path}: no shader compiler in this window`)
            : ['param expressions: no shader compiler in this window'],
      };
    }
    const read = (path: string) =>
      override && override.file === path
        ? Promise.resolve(override.text)
        : load(VFX_EFFECTS_DIR, path);
    return loadCustomModules(doc, read, compiler);
  };
}

/** Whether effect document `doc` names module file `file` (a name inside `vfx/`). */
export function effectUsesModuleFile(doc: unknown, file: string): boolean {
  return customModuleRefs(doc).some((r) => r.path === file);
}

/**
 * G2a-2: the editor diagnostics of a module file apply. An error naming `<file>:<line>:` (the
 * compiler's, mapped to the module file; the effect check prefixes it with the stack entry, e.g.
 * `update.m: lift.glsl:9: ...`) is underlined on that line of `text`; the rest are listed without a
 * place. The message is the whole error (it says which effect entry).
 */
export function moduleDiagnostics(
  file: string,
  text: string,
  errors: readonly string[],
): EditorDiagnostic[] {
  const path = `sketches/${VFX_EFFECTS_DIR}/${file}`;
  const at = new RegExp(`(?:^|[\\s/])${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:(\\d+):`);
  return errors.map((message) => {
    const m = at.exec(message);
    return { path, stage: 'Validate', message, range: m ? lineRange(text, Number(m[1])) : null };
  });
}

/** UTF-16 range of 1-based line `line` of `text` (null past the end). */
function lineRange(text: string, line: number): { from: number; to: number } | null {
  let from = 0;
  for (let i = 1; i < line; i++) {
    const nl = text.indexOf('\n', from);
    if (nl < 0) return null;
    from = nl + 1;
  }
  const end = text.indexOf('\n', from);
  return { from, to: end < 0 ? text.length : end };
}
