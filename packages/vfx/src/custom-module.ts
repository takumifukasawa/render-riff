/**
 * G2a (decision 0043 "G-S1 result", "Custom module file"): custom GLSL modules in an effect stack.
 *
 * A stack entry whose `module` ends in `.glsl` names a module file next to the effect file
 * (`vfx/<file>.glsl`). The app reads the file and compiles it with the shader compiler
 * (`compileVfxModule(<stack entry id>, source)`: GLSL -> `vm_<id>_*` WGSL functions, the
 * `rr-module` declaration, the call arguments and the WGSL -> GLSL map) and passes the results to
 * `validateEffect`, which turns each into a `BlockDef` with a `custom` part. Codegen splices the
 * functions into the kernel of the module's stage and calls
 * `vm_<id>_module(&pt, &ctx, lane.time, lane.dt, <args>)` in stack order, like a built-in block.
 *
 * - Params: `float` / `int` / `bool` are one `Lane.vp` slot each, like a built-in param; a `vecN`
 *   param is N float params `<name>_x`, `<name>_y`, ... (one slot each, live-editable alone).
 * - Locals: a read `local.<name>` is an input (an earlier module of the stack must write it); a
 *   written one is an output (`n_<id>.<name>`, passed by pointer; seeded from the earlier writer
 *   when the module also reads it).
 * - Runtime WGSL errors in a module's lines map back to the module file (`locateKernelMessage`).
 */
import {
  BLOCKS,
  type BlockDef,
  type InputPort,
  type OutputPort,
  type ParamDef,
  type PortType,
  type VfxStage,
} from './blocks';
import { VALUE_MODULE, isValueStage, valueBlock } from './blocks-value';
import { lastLocalWriter, type StackWriter } from './locals';
import {
  exprCompileId,
  exprKey,
  exprLocals,
  exprModuleSource,
  paramExpressions,
} from './param-expr';

/** The `compileVfxModule` result fields this package uses (shader-compiler-wasm `VfxModuleResult`). */
export interface CompiledVfxModule {
  ok: boolean;
  wgsl: string | null;
  entry: string;
  declaration: {
    doc: string | null;
    reads: string[];
    writes: string[];
    params: {
      name: string;
      type: CustomValueType;
      default: number[];
      min: number | null;
      max: number | null;
      unit: string | null;
      doc: string;
    }[];
  } | null;
  args: { name: string; kind: 'param' | 'local'; type: CustomValueType; byPointer: boolean }[];
  map: {
    wgslUtf16: { start: number; end: number };
    glsl: { bytes: { start: number; end: number } };
  }[];
  diagnostics: {
    message: string;
    line: number | null;
    /** G2b: the file range (UTF-16 offsets map an expression's column). */
    location?: { utf16: { start: number; end: number } } | null;
  }[];
}

export type CustomValueType = 'float' | 'vec2' | 'vec3' | 'vec4' | 'int' | 'bool';

/** A module file as the app hands it to `validateEffect` (key: the stack entry id). */
export interface CustomModuleInput {
  /** The stack entry's `module` (file name relative to the effect's folder). */
  path: string;
  source: string;
  compiled: CompiledVfxModule;
}

export type CustomModules = ReadonlyMap<string, CustomModuleInput>;

/** The custom part of a `BlockDef` (what codegen and the error map need). */
export interface CustomCall {
  path: string;
  entry: string;
  source: string;
  /** Call order after `(particle, ctx, time, deltaTime)`. */
  args: CompiledVfxModule['args'];
  map: CompiledVfxModule['map'];
  /** The compiled `vm_<id>_*` WGSL (without the codegen marker). */
  functions: string;
}

export const isCustomModuleRef = (module: unknown): module is string =>
  typeof module === 'string' && module.endsWith('.glsl');

/** What a module is called in a message: a module file by its file (`block.id` is `vm_<entry id>`). */
export const blockName = (b: BlockDef): string => b.custom?.path ?? b.id;

const STACKS = ['emitter', 'initialize', 'update', 'render'] as const;

/** Every custom module entry of an effect file (`{id, path}`), for the app to read and compile. */
export function customModuleRefs(input: unknown): { id: string; path: string; stage: string }[] {
  if (typeof input !== 'object' || input === null) return [];
  const out: { id: string; path: string; stage: string }[] = [];
  for (const stage of STACKS) {
    const list = (input as Record<string, unknown>)[stage];
    if (!Array.isArray(list)) continue;
    for (const m of list) {
      if (typeof m !== 'object' || m === null) continue;
      const { id, module } = m as Record<string, unknown>;
      if (typeof id === 'string' && isCustomModuleRef(module))
        out.push({ id, path: module, stage });
    }
  }
  return out;
}

const COMPONENTS = ['x', 'y', 'z', 'w'];
const WIDTH: Record<CustomValueType, number> = {
  float: 1,
  int: 1,
  bool: 1,
  vec2: 2,
  vec3: 3,
  vec4: 4,
};

/** Slot params of one declared param (`vecN` -> N floats `<name>_<c>`). */
function slotParams(
  p: NonNullable<CompiledVfxModule['declaration']>['params'][number],
): ParamDef[] {
  const base = { doc: p.doc, ...(p.unit ? { unit: p.unit } : {}) };
  const range = {
    ...(p.min !== null ? { min: p.min } : {}),
    ...(p.max !== null ? { max: p.max } : {}),
  };
  if (p.type === 'bool')
    return [{ ...base, name: p.name, type: 'bool', default: p.default[0] !== 0 }];
  if (p.type === 'int' || p.type === 'float')
    return [{ ...base, ...range, name: p.name, type: p.type, default: p.default[0] ?? 0 }];
  return COMPONENTS.slice(0, WIDTH[p.type]).map((c, i) => ({
    ...base,
    ...range,
    name: `${p.name}_${c}`,
    type: 'float' as const,
    default: p.default[i] ?? 0,
  }));
}

const PORT: Partial<Record<CustomValueType, PortType>> = {
  float: 'float',
  vec2: 'vec2',
  vec3: 'vec3',
  vec4: 'vec4',
  bool: 'bool',
};

/**
 * A compiled module as a `BlockDef` of `stage` (`id` = `vm_<entry id>`), or the errors
 * (`<path>:<line>: <message>`, the compiler's diagnostics located in the module file).
 */
export function customModuleBlock(
  id: string,
  stage: VfxStage,
  m: CustomModuleInput,
): { ok: true; block: BlockDef } | { ok: false; errors: string[] } {
  const c = m.compiled;
  if (!c.ok || !c.wgsl || !c.declaration) {
    const errs = c.diagnostics.map((d) => `${m.path}:${d.line ?? '?'}: ${d.message}`);
    return { ok: false, errors: errs.length > 0 ? errs : [`${m.path}: does not compile`] };
  }
  if (stage !== 'initialize' && stage !== 'update')
    return { ok: false, errors: [`${m.path}: a custom module can be in initialize or update`] };
  const errors: string[] = [];
  const inputs: InputPort[] = [];
  const outputs: OutputPort[] = [];
  for (const a of c.args) {
    if (a.kind !== 'local') continue;
    const type = PORT[a.type];
    if (!type) {
      errors.push(`${m.path}: local.${a.name} is ${a.type}; locals are float, vecN or bool`);
      continue;
    }
    if (c.declaration.reads.includes(`local.${a.name}`)) inputs.push({ name: a.name, type });
    if (a.byPointer) outputs.push({ name: a.name, type });
  }
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    block: {
      id: `vm_${id}`,
      stage,
      doc: c.declaration.doc ?? `Custom module ${m.path}.`,
      reads: c.declaration.reads.filter(
        (r) => r.startsWith('particle.') || r.startsWith('local.'),
      ) as BlockDef['reads'],
      writes: c.declaration.writes as BlockDef['writes'],
      inputs,
      outputs,
      params: c.declaration.params.flatMap(slotParams),
      wgsl: c.wgsl,
      custom: {
        path: m.path,
        entry: c.entry,
        source: m.source,
        args: c.args,
        map: c.map,
        functions: c.wgsl,
      },
    },
  };
}

/**
 * VX1: the entries of one stack of an effect document as writers of `local.*`, index for index
 * (locals.ts). An entry that does not resolve has unknown outputs; `validateEffect` reports it.
 */
export function stackWriters(
  list: readonly unknown[],
  stage: VfxStage,
  modules: CustomModules,
  blocks: ReadonlyMap<string, BlockDef> = BLOCKS,
): StackWriter[] {
  return list.map((m): StackWriter => {
    const { id, module, enabled } = (typeof m === 'object' && m !== null ? m : {}) as Record<
      string,
      unknown
    >;
    const w = { id: String(id), enabled: enabled !== false };
    if (typeof id !== 'string' || typeof module !== 'string') return { ...w, outputs: null };
    if (module === VALUE_MODULE)
      return { ...w, outputs: isValueStage(stage) ? valueBlock(id, stage).outputs : null };
    if (!isCustomModuleRef(module)) return { ...w, outputs: blocks.get(module)?.outputs ?? null };
    const file = modules.get(id);
    if (!file || file.path !== module) return { ...w, outputs: null };
    const c = customModuleBlock(id, stage, file);
    if (c.ok) return { ...w, outputs: c.block.outputs };
    const writes = file.compiled.declaration?.writes;
    const declared = writes?.flatMap((a) => (a.startsWith('local.') ? [a.slice(6)] : [])) ?? null;
    return { ...w, outputs: null, declared };
  });
}

/** The marker line codegen writes before a module's functions in a kernel. */
export const customMarker = (blockId: string, path: string): string =>
  `// ---- custom module ${blockId} (${path}) ----`;

const lineOfByte = (source: string, byte: number): number => {
  // module sources are UTF-8 files; count newlines among the first `byte` bytes
  const bytes = new TextEncoder().encode(source).subarray(0, byte);
  let line = 1;
  for (const b of bytes) if (b === 10) line++;
  return line;
};

/**
 * Map a WGSL compile message of a generated kernel (1-based line / column, as
 * `GPUCompilationMessage` gives them) into the custom module whose functions hold that line:
 * subtract the module's start line in the kernel, then look the offset up in the module's
 * WGSL -> GLSL map. Null when the line is not inside a custom module.
 */
export function locateKernelMessage(
  kernel: string,
  blocks: readonly BlockDef[],
  lineNum: number,
  linePos: number,
): { path: string; line: number } | null {
  const lines = kernel.split('\n');
  for (const b of blocks) {
    if (!b.custom) continue;
    const marker = lines.indexOf(customMarker(b.id, b.custom.path));
    if (marker < 0) continue;
    const first = marker + 2; // 1-based line of the functions' first line
    const fnLines = b.custom.functions.split('\n');
    const rel = lineNum - first; // 0-based line inside the functions
    if (rel < 0 || rel >= fnLines.length) continue;
    let off = Math.max(0, linePos - 1);
    for (let i = 0; i < rel; i++) off += fnLines[i]!.length + 1;
    let best: CustomCall['map'][number] | null = null;
    for (const e of b.custom.map) {
      const s = e.wgslUtf16;
      if (s.start <= off && off < Math.max(s.end, s.start + 1)) {
        if (!best || s.end - s.start < best.wgslUtf16.end - best.wgslUtf16.start) best = e;
      }
    }
    if (!best)
      for (const e of b.custom.map)
        if (e.wgslUtf16.start <= off && (!best || e.wgslUtf16.start > best.wgslUtf16.start))
          best = e;
    return {
      path: b.custom.path,
      line: best ? lineOfByte(b.custom.source, best.glsl.bytes.start) : 1,
    };
  }
  return null;
}

/** Whether an effect document needs the compiler: a module file or a G2b `{expr}` param. */
export const effectNeedsCompiler = (doc: unknown): boolean =>
  customModuleRefs(doc).length > 0 || paramExpressions(doc).length > 0;

/**
 * Read and compile every custom module file an effect document references (`customModuleRefs`),
 * and (G2b) every `{expr}` param value (`paramExpressions`, key `<module id>.<param>`, compile id
 * `xp_<module id>_<param>`, path `<module id>.<param>`).
 * `read(path)` returns the text of `vfx/<path>`; `compile(id, source)` is the shader compiler's
 * `compileVfxModule`. The files are compiled first: an expression that reads `local.*` needs the
 * type its writer gives it (VX1). It is left out, without an entry in `errors`, when it has no
 * writer (`validateEffect` says so), its writer does not compile, or its module is disabled. A file that cannot be read or compiled at the host level is left out (the
 * effect then fails validation with "is not loaded") and reported in `errors`.
 */
export async function loadCustomModules(
  doc: unknown,
  read: (path: string) => Promise<string>,
  compile: (id: string, source: string) => Promise<CompiledVfxModule>,
  blocks: ReadonlyMap<string, BlockDef> = BLOCKS,
): Promise<{ modules: Map<string, CustomModuleInput>; errors: string[] }> {
  const modules = new Map<string, CustomModuleInput>();
  const errors: string[] = [];
  await Promise.all(
    customModuleRefs(doc).map(async ({ id, path }) => {
      let source: string;
      try {
        source = await read(path);
      } catch (e) {
        errors.push(`vfx/${path}: cannot read: ${e instanceof Error ? e.message : String(e)}`);
        return;
      }
      try {
        modules.set(id, { path, source, compiled: await compile(id, source) });
      } catch (e) {
        errors.push(`vfx/${path}: cannot compile: ${e instanceof Error ? e.message : String(e)}`);
      }
    }),
  );
  const writers = new Map(
    (['initialize', 'update'] as const).map((stage) => {
      const list = (doc as Record<string, unknown> | null)?.[stage];
      return [
        stage as string,
        stackWriters(Array.isArray(list) ? list : [], stage, modules, blocks),
      ];
    }),
  );
  await Promise.all(
    paramExpressions(doc).map(async ({ moduleId, param, expr, stage, index, enabled }) => {
      const key = exprKey(moduleId, param);
      const types = new Map<string, PortType>();
      for (const name of exprLocals(expr)) {
        const w = enabled && lastLocalWriter(writers.get(stage)?.slice(0, index) ?? [], name);
        if (!w || w.kind !== 'found') return;
        types.set(name, w.output.type);
      }
      const source = exprModuleSource(expr, types);
      try {
        modules.set(key, {
          path: key,
          source,
          compiled: await compile(exprCompileId(moduleId, param), source),
        });
      } catch (e) {
        errors.push(`${key}: cannot compile: ${e instanceof Error ? e.message : String(e)}`);
      }
    }),
  );
  return { modules, errors };
}
