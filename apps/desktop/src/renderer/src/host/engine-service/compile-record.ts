/**
 * F6-3 (plan f6-export, "シェーダーの表"): the output window records every compile request it
 * sends and its result, so the export can ship the WGSL of what the output actually runs (the
 * web player has no GLSL compiler). The engine service wraps the preload's `compile` once with
 * `recordingCompile` and hands the wrapped function to every caller (stage-1 apply controller,
 * SDF maps, materials, post passes, user passes, the stage-3 runtime, VFX module / expression compiles via
 * `stage3/vfx/module-files.ts`).
 *
 * Cost: nothing per frame (only compiles are recorded). Per target (`sketchPath` + fragment id)
 * the record holds the latest attempt and the newest success: references to the request's code and
 * the response's WGSL / map / module result, no copies. Template slots keep one success each; VFX
 * module / expression entries (whose fragment id is a stack entry id, shared by effects) are kept
 * per code: those of the effects that run (`inUse`) always, and at most `MODULE_KEEP` others. Hashing (sha256) runs only when the table is asked for.
 */
import { MATERIALS_DIR, SDF_MAP_SKETCH } from '@render-riff/scene';
import { POST_DIR } from '@render-riff/features';
import {
  BUILTIN_EFFECT_FILES,
  VFX_EFFECTS_DIR,
  exprCompileId,
  type CustomModules,
} from '@render-riff/vfx';
import defaultAcceleration from '../../fixtures/acceleration-default.glsl?raw';
import {
  VFX_MODULE_FRAGMENT_PREFIX,
  type CompileRequest,
  type CompileResponse,
} from '../../../../shared/compiler-protocol';
import {
  shaderKey,
  shaderTargetOf,
  type ExportShaders,
  type ShaderProblem,
  type ShaderTableEntry,
} from '../../../../shared/export/shader-table';
import { exportLimitsOf } from '../../../../shared/export/limits';
import type { ExportSettings } from '../../../../shared/export/report';
import { sanitizeFunctionFiles } from '../../../../shared/function-files';
import {
  VFX_MODULE_SKETCH,
  fieldFunction,
  freeParticlesFunction,
  materialShaderFileOf,
  postFullPassFunction,
  postGradeFunction,
  postShaderFileOf,
  sdfMapFileOf,
  vfxModuleFileOf,
} from '../../functions/function-table';

export type CompileFn = (req: CompileRequest) => Promise<CompileResponse>;

/**
 * Module / expression successes kept (distinct code) that no running effect uses; the oldest of
 * them is dropped past this. One in use is compiled only when its effect is built, so a dropped one
 * would be missing in the export until then.
 */
export const MODULE_KEEP = 256;

type Success = { seq: number; req: CompileRequest; entry: Omit<ShaderTableEntry, 'kind' | 'id'> };
type Attempt = {
  seq: number;
  req: CompileRequest;
  failure: Omit<FailedProblem, 'type' | 'kind' | 'id' | 'source'> | null;
};
type FailedProblem = Extract<ShaderProblem, { type: 'compile-failed' }>;

export type CompileRecord = {
  seq: number;
  /** Requests sent and not answered yet. */
  inFlight: number;
  /** target -> latest attempt (by send order). */
  readonly attempts: Map<string, Attempt>;
  /** slot target -> newest success. */
  readonly slots: Map<string, Success>;
  /** module target + code -> success (insertion order = age). */
  readonly modules: Map<string, Success>;
  /** The compiled modules of the effects that run; asked when a compile finds the record full. */
  readonly inUse: () => Iterable<CustomModules>;
};

export function createCompileRecord(inUse: CompileRecord['inUse'] = () => []): CompileRecord {
  return { seq: 0, inFlight: 0, attempts: new Map(), slots: new Map(), modules: new Map(), inUse };
}

const targetOf = (req: CompileRequest) => `${req.sketchPath}\u0000${req.fragmentId}`;

/** `compile` that records each request and its result in `rec` (the response is passed through). */
export function recordingCompile(rec: CompileRecord, compile: CompileFn): CompileFn {
  return async (req) => {
    const seq = ++rec.seq;
    let res: CompileResponse;
    rec.inFlight++;
    try {
      res = await compile(req);
    } catch (e) {
      rec.inFlight--;
      noteAttempt(rec, seq, req, {
        message: e instanceof Error ? e.message : String(e),
        diagnostics: [],
      });
      throw e;
    }
    rec.inFlight--;
    noteResponse(rec, seq, req, res);
    return res;
  };
}

function noteAttempt(
  rec: CompileRecord,
  seq: number,
  req: CompileRequest,
  failure: Attempt['failure'],
) {
  const target = targetOf(req);
  const prev = rec.attempts.get(target);
  if (!prev || prev.seq < seq) rec.attempts.set(target, { seq, req, failure });
}

function noteResponse(rec: CompileRecord, seq: number, req: CompileRequest, res: CompileResponse) {
  const r = res.vfxModule ?? res.result;
  if (!r || r.ok === false || r.wgsl === null || r.diagnostics.length > 0) {
    noteAttempt(rec, seq, req, {
      message: res.hostError ?? r?.diagnostics[0]?.message ?? 'compile failed',
      diagnostics: r?.diagnostics ?? [],
    });
    return;
  }
  noteAttempt(rec, seq, req, null);
  const success: Success = {
    seq,
    req,
    entry: {
      source: req.sketchPath,
      text: r.wgsl,
      map: r.map,
      ...(res.vfxModule ? { vfxModule: res.vfxModule } : {}),
      ...(res.result?.material ? { material: res.result.material } : {}),
      ...(res.result?.post ? { post: res.result.post } : {}),
    },
  };
  const target = targetOf(req);
  if (shaderTargetOf(req.fragmentId).kind === 'slot') {
    const prev = rec.slots.get(target);
    if (!prev || prev.seq < seq) rec.slots.set(target, success);
    return;
  }
  const key = `${target}\u0000${req.code}`;
  rec.modules.delete(key);
  rec.modules.set(key, success);
  if (rec.modules.size > MODULE_KEEP) dropOldModules(rec);
}

const moduleKey = (fragmentId: string, code: string) => `${fragmentId}\u0000${code}`;

/** The `moduleKey`s of compiled modules: an expression's entry is `<module id>.<param>` (`exprKey`). */
function moduleKeysOf(lists: Iterable<CustomModules>): Set<string> {
  const out = new Set<string>();
  for (const modules of lists)
    for (const [key, { source }] of modules) {
      const dot = key.indexOf('.');
      const id = dot < 0 ? key : exprCompileId(key.slice(0, dot), key.slice(dot + 1));
      out.add(moduleKey(`${VFX_MODULE_FRAGMENT_PREFIX}${id}`, source));
    }
  return out;
}

/** Drop the oldest entries no running effect uses until `MODULE_KEEP` of those are left. */
function dropOldModules(rec: CompileRecord): void {
  const used = moduleKeysOf(rec.inUse());
  const spare = [...rec.modules].filter(
    ([, { req }]) => !used.has(moduleKey(req.fragmentId, req.code)),
  );
  for (const [key] of spare.slice(0, Math.max(0, spare.length - MODULE_KEEP)))
    rec.modules.delete(key);
}

/** Which function a compile was for. The path alone does not say: a project can map a fixed one. */
export type CompileTarget = Pick<CompileRequest, 'sketchPath' | 'fragmentId'>;

/** Forget the compiles of the functions `isGone` says: the file is gone and nothing uses it. */
export function forgetCompiles(rec: CompileRecord, isGone: (t: CompileTarget) => boolean): void {
  for (const map of [rec.attempts, rec.slots])
    for (const [target, x] of map) if (isGone(x.req)) map.delete(target);
}

const always = () => true;

/**
 * The table of what the output runs now, and the targets whose latest compile failed (of the
 * functions `inUse`: G5R). `ships`: the slot compiles that belong in the table (M4X: not a variant
 * the output has left).
 */
export async function shaderTableOf(
  rec: CompileRecord,
  inUse: (t: CompileTarget) => boolean = always,
  ships: (t: CompileTarget) => boolean = always,
): Promise<ExportShaders> {
  const table: ExportShaders['table'] = {};
  const slots = [...rec.slots.values()].filter((s) => ships(s.req));
  for (const s of [...slots, ...rec.modules.values()]) {
    const { kind, id } = shaderTargetOf(s.req.fragmentId);
    table[await shaderKey(s.req)] = { kind, id, ...s.entry };
  }
  const problems: ShaderProblem[] = [];
  for (const a of [...rec.attempts.values()].sort((x, y) => x.seq - y.seq)) {
    if (!a.failure || !inUse(a.req)) continue;
    const { kind, id } = shaderTargetOf(a.req.fragmentId);
    problems.push({ type: 'compile-failed', kind, id, source: a.req.sketchPath, ...a.failure });
  }
  return { table, problems };
}

const FIXED_FUNCTIONS = [
  freeParticlesFunction(
    () => undefined,
    () => '',
  ),
  fieldFunction(''),
  postGradeFunction(),
  postFullPassFunction(),
];

/**
 * F6-8: what the export needs from the output besides the shader table: the fixed functions'
 * default path and body (the free-particles default is main's, written on load: '' here) and the
 * effect files the app ships (the player reads them without a fallback).
 */
export function exportSettingsOf(
  resolution: string,
  state: { stage3: boolean; compiling: number; storageBytes?: number } = {
    stage3: true,
    compiling: 0,
  },
): ExportSettings {
  const defaults: Readonly<Record<string, string>> = {
    [fieldFunction().id]: fieldFunction().defaultText(),
  };
  const { storageBytes, ...rest } = state;
  return {
    resolution,
    ...rest,
    limits: exportLimitsOf({ storageBytes: storageBytes ?? 0 }),
    functions: FIXED_FUNCTIONS.map((f) => ({
      id: f.id,
      path: `${f.sketch}/${f.file}`,
      defaultText: defaults[f.id] ?? f.defaultText(),
    })),
    effects: [...BUILTIN_EFFECT_FILES].map(([id, f]) => ({
      id,
      path: `${VFX_EFFECTS_DIR}/${f.file}`,
      text: f.text,
    })),
  };
}

/** `<sketch>/<file>` of function `id` (the project's function file map first), null = unknown. */
export function functionFileOf(
  id: string,
  functionFiles: Readonly<Record<string, string>>,
): string | null {
  const sdf = sdfMapFileOf(id);
  if (sdf) return `${SDF_MAP_SKETCH}/${sdf}`;
  const material = materialShaderFileOf(id);
  if (material) return `${MATERIALS_DIR}/${material}`;
  const post = postShaderFileOf(id);
  if (post) return `${POST_DIR}/${post}`;
  const module = vfxModuleFileOf(id);
  if (module) return `${VFX_MODULE_SKETCH}/${module}`;
  const fixed = FIXED_FUNCTIONS.find((f) => f.id === id);
  if (!fixed) return null;
  return functionFiles[id] ?? `${fixed.sketch}/${fixed.file}`;
}

/**
 * Functions whose file on disk is not the text the output runs (`applied`: function id -> the
 * applied text): unsaved in the output, saved but not applied, or unreadable. `read(sketch,
 * file)` is the sketch file API's load (without a fallback: a missing file throws). A function that is
 * not `inUse` (by its id) is not exported, so it is not looked at.
 */
export async function notAppliedProblems(
  applied: ReadonlyMap<string, string>,
  read: (sketch: string, file: string) => Promise<string>,
  rawFunctionFiles: unknown,
  inUse: (functionId: string) => boolean = always,
): Promise<ShaderProblem[]> {
  const functionFiles = sanitizeFunctionFiles(rawFunctionFiles);
  const problems: ShaderProblem[] = [];
  for (const [functionId, text] of applied) {
    const path = functionFileOf(functionId, functionFiles);
    if (path === null || !inUse(functionId)) continue;
    const slash = path.indexOf('/');
    let disk: string;
    try {
      disk = await read(path.slice(0, slash), path.slice(slash + 1));
    } catch (e) {
      problems.push({
        type: 'not-applied',
        functionId,
        file: path,
        message: `${path}: cannot read (${e instanceof Error ? e.message : String(e)}); save the function`,
      });
      continue;
    }
    if (disk !== text)
      problems.push({
        type: 'not-applied',
        functionId,
        file: path,
        message: `${path}: the file differs from the text the output runs; save and apply it`,
      });
  }
  // F6-14: a free lane never applied runs the engine's built-in acceleration; a saved file that
  // differs from it is saved but not applied (an unreadable file is the default, nothing to say)
  const free = freeParticlesFunction(
    () => undefined,
    () => '',
  );
  if (!applied.has(free.id)) {
    const path = functionFileOf(free.id, functionFiles);
    if (path !== null) {
      const slash = path.indexOf('/');
      const disk = await read(path.slice(0, slash), path.slice(slash + 1)).catch(() => null);
      if (disk !== null && disk !== defaultAcceleration)
        problems.push({
          type: 'not-applied',
          functionId: free.id,
          file: path,
          message: `${path}: the file differs from the text the output runs; save and apply it`,
        });
    }
  }
  return problems;
}
