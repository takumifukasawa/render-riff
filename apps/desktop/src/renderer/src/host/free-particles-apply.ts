/**
 * G2c: the stage-1 `free-particles.acceleration` apply on the `freeParticles` lane. The editor
 * sends the bare `acceleration()` text; it is wrapped as the effect's module file
 * (`accelerationModuleSource`), compiled with `compileVfxModule` (`vfxModule:acceleration`),
 * validated as the effect and turned into the lane's post kernel. The result is handed to the
 * stage-1 apply controller in the `CompileResult` shape it already knows, with every location
 * moved into the user's text:
 *
 * - compile diagnostics: module-file ranges minus `ACCELERATION_TEXT_START` (fragment
 *   `acceleration`; text outside the user's function = no range)
 * - `wgsl` = the generated post kernel, `map` = the module's map moved to where codegen put the
 *   module's functions, so a WebGPU message on the kernel (and the dev substitutions on it)
 *   back-maps to the user's text unchanged (`backmapWebGpuMessage`)
 *
 * No GPU and no IPC here: `compile` is the compiler utility's (pure, unit-tested with the WASM).
 */
import {
  ACCELERATION_TEXT_START,
  FREE_ACCELERATION_ENTRY,
  FREE_ACCELERATION_MODULE_FILE,
  FREE_PARTICLES_VFX,
  accelerationModuleSource,
  customMarker,
  generateLaneShaders,
  validateEffect,
  type CompiledVfxModule,
  type CustomModules,
  type EffectDef,
  type ResolvedEffect,
} from '@render-riff/vfx';
import type {
  CompileResult,
  Diagnostic,
  Location,
  MapEntry,
  VfxModuleResult,
} from '@render-riff/shader-compiler-wasm/types';
import {
  VFX_MODULE_FRAGMENT_PREFIX,
  type CompileRequest,
  type CompileResponse,
} from '../../../shared/compiler-protocol';
import type { FreeLaneSource } from '../engine/engine';
import { freeModulesOf, type FreeLaneRun } from './free-particles-source';

/** The editor fragment id of the stage-1 function (the apply controller's default). */
export const FREE_FRAGMENT_ID = 'acceleration';

/** What one compile gives the Engine: the effect (null on failure) and the kernel text. */
export interface FreeKernelCompile {
  result: CompileResult;
  effect: ResolvedEffect | null;
  /** FU2: the definition and module files `effect` was made from (null on failure). */
  run: FreeLaneRun | null;
}

/**
 * The effect for an acceleration text and its compiled module file. FX-FP: `def` = the project's
 * `vfx/freeParticles.vfx.json` (default: the shipped one). VX1c: `modules` = that document's
 * compiled module files and expressions.
 */
export function resolveFreeEffect(
  text: string,
  compiled: CompiledVfxModule,
  def: EffectDef = FREE_PARTICLES_VFX,
  modules?: CustomModules,
): { ok: true; effect: ResolvedEffect } | { ok: false; errors: string[] } {
  const r = validateEffect(def, undefined, freeModulesOf(text, compiled, modules));
  return r.ok ? { ok: true, effect: r.effect } : { ok: false, errors: r.errors };
}

const utf8Length = (s: string): number => new TextEncoder().encode(s).length;

/** A module-file location as a location in the user's text (null fragment outside it). */
function userLocation(loc: Location, text: string, textBytes: number): Location {
  const start = ACCELERATION_TEXT_START;
  const inside =
    loc.utf16.start >= start &&
    loc.utf16.end <= start + text.length &&
    loc.bytes.start >= start &&
    loc.bytes.end <= start + textBytes;
  if (!inside) return { ...loc, fragmentId: null };
  return {
    fragmentId: FREE_FRAGMENT_ID,
    bytes: { start: loc.bytes.start - start, end: loc.bytes.end - start },
    utf16: { start: loc.utf16.start - start, end: loc.utf16.end - start },
    assembledBytes: loc.bytes,
  };
}

/**
 * The compiler's module result for `text` -> the apply controller's `CompileResult` (kernel WGSL,
 * user-text locations) and the effect the Engine builds the lane from.
 */
export function freeKernelCompile(
  text: string,
  compiled: VfxModuleResult,
  def: EffectDef = FREE_PARTICLES_VFX,
  modules?: CustomModules,
): FreeKernelCompile {
  const textBytes = utf8Length(text);
  const fail = (diagnostics: Diagnostic[]): FreeKernelCompile => ({
    result: { ok: false, wgsl: null, map: [], diagnostics, assembledGlsl: '', fragments: [] },
    effect: null,
    run: null,
  });
  if (!compiled.ok || compiled.wgsl === null) {
    const list = compiled.diagnostics.map((d) => ({
      stage: d.stage,
      message: d.message,
      location: d.location ? userLocation(d.location, text, textBytes) : null,
    }));
    return fail(
      list.length > 0 ? list : [{ stage: 'write', message: 'no WGSL produced', location: null }],
    );
  }
  const r = resolveFreeEffect(text, compiled as CompiledVfxModule, def, modules);
  if (!r.ok)
    return fail(r.errors.map((message) => ({ stage: 'validate', message, location: null })));
  const kernel = generateLaneShaders(r.effect).post;
  const marker = `${customMarker(`vm_${FREE_ACCELERATION_ENTRY}`, FREE_ACCELERATION_MODULE_FILE)}\n`;
  const at = kernel.indexOf(marker);
  const run = { def, modules: freeModulesOf(text, compiled as CompiledVfxModule, modules) };
  // VX1c: an effect without the acceleration entry runs too; nothing maps back to the text then
  if (at < 0)
    return {
      result: {
        ok: true,
        wgsl: kernel,
        map: [],
        diagnostics: [],
        assembledGlsl: '',
        fragments: [],
      },
      effect: r.effect,
      run,
    };
  if (!kernel.startsWith(compiled.wgsl, at + marker.length))
    throw new Error('free particles: the post kernel does not hold the module functions');
  const fnUtf16 = at + marker.length;
  const fnBytes = utf8Length(kernel.slice(0, fnUtf16));
  const map: MapEntry[] = compiled.map.map((e) => ({
    kind: e.kind,
    wgslUtf16: { start: e.wgslUtf16.start + fnUtf16, end: e.wgslUtf16.end + fnUtf16 },
    wgslBytes: { start: e.wgslBytes.start + fnBytes, end: e.wgslBytes.end + fnBytes },
    glsl: userLocation(e.glsl, text, textBytes),
  }));
  return {
    result: { ok: true, wgsl: kernel, map, diagnostics: [], assembledGlsl: '', fragments: [] },
    effect: r.effect,
    run,
  };
}

/**
 * The apply controller's `compile` for the free-particles function: the bare text goes out as the
 * module file (`vfxModule:acceleration`), the answer comes back as the kernel `CompileResult`;
 * `source(wgsl, revision)` is then what the Engine builds for that revision (`lane`; `wgsl` = the
 * kernel the controller passes on, possibly a dev substitution of it) and what the stage-3 lanes
 * run once it is live (`run`, FU2: the same compile result). FX-FP / VX1c: `base()` = the
 * effect definition each compile builds on (the project's effect file) and its other modules.
 */
export function createFreeApplyCompile(
  compile: (req: CompileRequest) => Promise<CompileResponse>,
  base: () => { readonly def: EffectDef; readonly modules?: CustomModules } = () => ({
    def: FREE_PARTICLES_VFX,
  }),
): {
  compile: (req: CompileRequest) => Promise<CompileResponse>;
  source: (wgsl: string, revision: number) => { lane: FreeLaneSource; run: FreeLaneRun };
} {
  const built = new Map<number, { effect: ResolvedEffect; run: FreeLaneRun }>();
  return {
    compile: async (req) => {
      const res = await compile({
        ...req,
        fragmentId: `${VFX_MODULE_FRAGMENT_PREFIX}${FREE_ACCELERATION_ENTRY}`,
        code: accelerationModuleSource(req.code),
      });
      const out: CompileResponse = { ...res, fragmentId: req.fragmentId };
      if (!res.vfxModule) return out;
      const { def, modules } = base();
      const k = freeKernelCompile(req.code, res.vfxModule, def, modules);
      if (k.effect && k.run) built.set(req.revision, { effect: k.effect, run: k.run });
      return { ...out, result: k.result };
    },
    source: (wgsl, revision) => {
      const b = built.get(revision);
      for (const r of [...built.keys()]) if (r <= revision) built.delete(r);
      if (!b) throw new Error(`free particles: no compiled effect for revision ${revision}`);
      return { lane: { effect: b.effect, post: wgsl }, run: b.run };
    },
  };
}
