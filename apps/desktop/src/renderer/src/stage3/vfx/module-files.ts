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
  moduleSeedText,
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
import { currentModuleText, outputAppliedModules, type AppliedModules } from './applied-modules';

export type ModuleCompiler = (id: string, source: string) => Promise<CompiledVfxModule>;

/**
 * `override`: a module file's text to use instead of the current one (an editor apply, G2a-2).
 * `saved` (VS1): the files as they are on disk, without the applied texts.
 */
export type EffectModulesLoader = (
  doc: unknown,
  override?: { file: string; text: string },
  saved?: boolean,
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
 * F6-3 / F6-7: the output engine service's recording compile (set once it exists; in the app it
 * wraps the preload's compiler, `output-boot.ts`; in the web player the shader table), so module
 * and expression compiles land in the export's shader table like every other compile. This module
 * reads no `window.api`: the player's bundle must not reach it (`apps/player` bundle walker).
 */
let outputCompiler: ModuleCompiler | null = null;
export function setModuleCompile(compile: Compile | null): void {
  outputCompiler = moduleCompilerOf(compile);
}

/**
 * Read + compile the module files an effect document names and its `{expr}` param values (G2b);
 * none: no IPC at all. `compiler` omitted: the engine service's compile, looked up per load (a
 * loader made before the service exists still finds it); `null`: no compiler. `applied`: the texts
 * applied but not saved, read in place of their files (VS1).
 */
export function effectModulesLoader(
  load: SketchApi['load'],
  compiler?: ModuleCompiler | null,
  applied: AppliedModules = outputAppliedModules,
): EffectModulesLoader {
  return async (doc, override, saved) => {
    if (!effectNeedsCompiler(doc)) return { modules: new Map(), errors: [] };
    const c = compiler === undefined ? outputCompiler : compiler;
    if (!c) {
      const refs = customModuleRefs(doc);
      return {
        modules: new Map(),
        errors:
          refs.length > 0
            ? refs.map((r) => `${VFX_EFFECTS_DIR}/${r.path}: no shader compiler in this window`)
            : ['param expressions: no shader compiler in this window'],
      };
    }
    const read = (path: string) => {
      const fromFile = () => load(VFX_EFFECTS_DIR, path, moduleSeedText(path));
      if (override?.file === path) return Promise.resolve(override.text);
      return saved ? fromFile() : currentModuleText(applied, path, fromFile);
    };
    return loadCustomModules(doc, read, c);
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
