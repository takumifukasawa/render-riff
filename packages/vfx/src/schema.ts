/**
 * Effect definition = a Niagara-like stack (decision 0043 #2 / #3), JSON-serializable data.
 * Schema (version 2):
 *
 *   {
 *     "schema": "render-riff.vfx-effect", "version": 2,
 *     "id": "pointcloud", "name": "Point cloud", "capacity": 98304,
 *     "emitter":    [ { "id": "spawnRate", "module": "SpawnRate", "params": { "trigger": "captureBurst" } } ],
 *     "initialize": [ { "id": "spawn", "module": "PositionFromDepth", "params": { "gridCols": 320 } },
 *                     { "id": "color", "module": "SetColorFromCapture" } ],
 *     "update":     [ { "id": "age", "module": "AgeAndKill" }, ... ],
 *     "render":     [ { "id": "out", "module": "OutputQuad" } ]
 *   }
 *
 * - Stages: `emitter` (CPU, exactly one module: the spawn request), `initialize` (the spawn
 *   kernel; the first module is the spawn position source and may reject), `update` (the post
 *   kernel; exactly one `kills` module, AgeAndKill), `render` (exactly one module). A module's
 *   stage must be the stack it is in. Order = stack order.
 * - Data passes through attributes, no edges: `particle.*` is stored, `local.*` lives inside one
 *   kernel. A module reading `local.<name>` needs an earlier module of the same stack writing it
 *   (the latest one wins); otherwise the error names the module.
 * - Module ids are unique across the stacks (`[A-Za-z][A-Za-z0-9_]{0,31}`); they name the live
 *   params (`vfx.<effect>.<module id>.<param>`, lane-params.ts). Errors about a module start with
 *   `<stage>.<module id>`.
 * - params: by name; missing = module default. float/int are numbers in [min, max] (int must be
 *   an integer), bool is a boolean, enum is one of `options`. Every GPU module param takes one
 *   f32 slot of `Lane.vp` (stack order), at most VFX_PARAM_SLOTS; emitter params are CPU only.
 * - `enabled` (G3-0, default true): a disabled module emits no call but keeps its validation,
 *   slots, live params and declarations; `local.*` writers, the kills module and the trails rules
 *   count enabled modules only; the emitter, render and first initialize module must be enabled.
 * - `Value` (VX1, blocks-value.ts; initialize / update) writes its param `value` to
 *   `local.<module id>`; its entry may have `range: [min, max]`, the range of that param.
 * - Custom modules (G2a, custom-module.ts): a `module` ending in `.glsl` names a GLSL module file
 *   next to the effect file; `validateEffect` takes the compiled files (by stack entry id).
 * - `userUpdate` (the separate GLSL `update` kernel before G2a) is no longer part of the format:
 *   a file that still has it reads without it (the post kernel integrates `p += v * dt` itself);
 *   its GLSL is dropped (move it into a custom module: `velocity += update(...) * deltaTime`).
 *
 * Version 1 (graph-shaped: `nodes` + `edges`, `update.source`) is still read: `upgradeEffectV1`
 * converts it (SpawnFromDepth -> SpawnRate emitter + PositionFromDepth; an edge becomes a
 * `local.*` of the output port's name).
 */
import { disabledNote, trailsErrors } from './blocks-trails';
import { VALUE_MODULE, isValueStage, parseValueRange, valueBlock } from './blocks-value';
import {
  customModuleBlock,
  isCustomModuleRef,
  blockName,
  stackWriters,
  type CustomModules,
} from './custom-module';
import { lastLocalWriter, missingLocalReason, type StackWriter } from './locals';
import {
  exprKey,
  isParamBinding,
  resolveBinding,
  type BindingScope,
  type ParamBinding,
  type ResolvedBinding,
} from './param-expr';
import {
  BLOCKS,
  PARTICLE_MEMBERS,
  PARTICLE_USER_IN_KERNEL,
  V1_SPAWN_EMITTER_PARAMS,
  VFX_STAGES,
  type BlockDef,
  type ParamDef,
  type VfxStage,
} from './blocks';

export const VFX_SCHEMA_ID = 'render-riff.vfx-effect';
export const VFX_SCHEMA_VERSION = 2;
/** Kernels are 1-D dispatches of 64: 65535 workgroups. */
export const VFX_MAX_CAPACITY = 65_535 * 64;
/** Float slots in the lane uniform for module params (`Lane.vp`). */
export const VFX_PARAM_SLOTS = 64;
const ID_RE = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
/** A literal param value. */
export type ParamLiteral = number | boolean | string;
/** G2b: a literal or a binding (`{bind}` / `{expr}`, param-expr.ts). */
export type ParamValue = ParamLiteral | ParamBinding;

export interface EffectModule {
  id: string;
  /** Module id in the registry (`BLOCKS`), or a custom module file (`<name>.glsl`). */
  module: string;
  params?: Record<string, ParamValue>;
  /**
   * G3-0: default true. A disabled module emits no call; it keeps its validation, slots, live
   * params and its function / binding declarations. `local.*` writers, the kills module and the
   * trails rules count enabled modules only. The emitter, render and first initialize module
   * cannot be disabled.
   */
  enabled?: boolean;
  /** VX1, `Value` only: [min, max] of its live param `value` (none = no range, no MIDI). */
  range?: readonly [number, number];
}

export interface EffectDef {
  schema: typeof VFX_SCHEMA_ID;
  version: typeof VFX_SCHEMA_VERSION;
  id: string;
  name: string;
  capacity: number;
  emitter: EffectModule[];
  initialize: EffectModule[];
  update: EffectModule[];
  render: EffectModule[];
}

/** Schema version 1 (graph-shaped), read through `upgradeEffectV1`. */
export interface EffectDefV1 {
  schema: typeof VFX_SCHEMA_ID;
  version: 1;
  id: string;
  name: string;
  capacity: number;
  nodes: { id: string; block: string; params?: Record<string, ParamLiteral> }[];
  edges: { from: { node: string; port: string }; to: { node: string; port: string } }[];
  update: { source: string };
}

export interface ResolvedModule {
  id: string;
  block: BlockDef;
  stage: VfxStage;
  /** Every param of the module, as the f32 the kernel sees (bool 0/1, enum = index). */
  values: Record<string, number>;
  /** Raw (validated) values, defaults filled (a bound param: its default). */
  raw: Record<string, ParamLiteral>;
  /**
   * G2b: params whose value is a `{bind}` / `{expr}` (param-expr.ts); codegen passes the binding
   * instead of the slot. `block.reads` then includes what the bindings read.
   */
  bindings: Record<string, ResolvedBinding>;
  /** Param name -> slot in `Lane.vp` (none for emitter modules). */
  slots: Record<string, number>;
  /** G3-0: false = no call in the kernel (declarations, slots and live params stay). */
  enabled: boolean;
}
/** @deprecated schema v1 name of `ResolvedModule`. */
export type ResolvedNode = ResolvedModule;

/** Where a module's `local.<name>` read comes from: the latest earlier writer in its stack. */
export interface LocalSource {
  module: string;
  /** The field of the writer's result (`OutputPort.field`, default the local's name). */
  port: string;
}

export interface ResolvedEffect {
  def: EffectDef;
  emitter: ResolvedModule;
  /** initialize[0] is the spawn position source. */
  initialize: ResolvedModule[];
  update: ResolvedModule[];
  render: ResolvedModule;
  /** `"<module>.<local name>"` -> writer. */
  locals: ReadonlyMap<string, LocalSource>;
  /** Initial `Lane.vp` contents. */
  paramValues: Float32Array;
}

export type ValidationResult =
  { ok: true; effect: ResolvedEffect } | { ok: false; errors: string[] };

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Every module of a resolved effect in stack order. */
export const effectModules = (e: ResolvedEffect): ResolvedModule[] => [
  e.emitter,
  ...e.initialize,
  ...e.update,
  e.render,
];

/** The spawn position source (first initialize module). */
export const positionSource = (e: ResolvedEffect): ResolvedModule => e.initialize[0]!;

function paramValue(p: ParamDef, v: unknown, where: string, errors: string[]): ParamLiteral {
  if (v === undefined) return p.default;
  switch (p.type) {
    case 'float':
    case 'int': {
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        errors.push(`${where}: expected a number`);
        return p.default;
      }
      if (p.type === 'int' && !Number.isInteger(v)) errors.push(`${where}: expected an integer`);
      if ((p.min !== undefined && v < p.min) || (p.max !== undefined && v > p.max))
        errors.push(`${where}: ${v} is out of range [${p.min ?? '-inf'}, ${p.max ?? 'inf'}]`);
      return v;
    }
    case 'bool':
      if (typeof v !== 'boolean') {
        errors.push(`${where}: expected a boolean`);
        return p.default;
      }
      return v;
    case 'enum':
      if (typeof v !== 'string' || !p.options.includes(v)) {
        errors.push(`${where}: expected one of ${p.options.join(' | ')}`);
        return p.default;
      }
      return v;
  }
}

function toF32(p: ParamDef, v: ParamLiteral): number {
  if (p.type === 'bool') return v ? 1 : 0;
  if (p.type === 'enum') return Math.max(0, p.options.indexOf(v as string));
  return v as number;
}

const idOf = (m: unknown): unknown => (isObj(m) ? m['id'] : undefined);

/**
 * Schema v1 -> v2 (0043, G0b). Nodes go to the stack of their block's stage (v1 `output` ->
 * render), in v1 execution order (declaration order, edge sources first). `SpawnFromDepth`
 * becomes the emitter module `SpawnRate` (trigger / rate / burstCount, id `spawnRate`) plus the
 * first initialize module `PositionFromDepth`, which keeps the node id (and so the param ids of
 * the sampling / filter params). An edge becomes a `local.*` named after the output port, so the
 * input port must have the same name. Errors start with `v1:`; the result is validated as v2.
 */
export function upgradeEffectV1(
  input: Record<string, unknown>,
): { ok: true; def: Record<string, unknown> } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const nodes = input['nodes'];
  const edges = input['edges'];
  if (!Array.isArray(nodes)) errors.push('nodes: expected an array');
  if (!Array.isArray(edges)) errors.push('edges: expected an array');
  if (!Array.isArray(nodes) || !Array.isArray(edges))
    return { ok: false, errors: errors.map((e) => `v1: ${e}`) };
  const stacks: Record<VfxStage, unknown[]> = {
    emitter: [],
    initialize: [],
    update: [],
    render: [],
  };
  const ids = new Set(nodes.map(idOf));
  const stageOf = new Map<unknown, VfxStage>();
  for (const n of nodes) {
    const block = isObj(n) ? n['block'] : undefined;
    if (!isObj(n) || typeof block !== 'string') {
      stacks.update.push(n); // the v2 validation reports it
      continue;
    }
    if (block !== 'SpawnFromDepth') {
      const stage = BLOCKS.get(block)?.stage ?? 'update';
      stageOf.set(n['id'], stage);
      const m: Record<string, unknown> = { id: n['id'], module: block };
      if (n['params'] !== undefined) m['params'] = n['params'];
      stacks[stage].push(m);
      continue;
    }
    stageOf.set(n['id'], 'initialize');
    const params = isObj(n['params']) ? n['params'] : {};
    const emit: Record<string, unknown> = {};
    const pos: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(params))
      (V1_SPAWN_EMITTER_PARAMS.includes(k) ? emit : pos)[k] = v;
    let emitId = 'spawnRate';
    for (let k = 2; ids.has(emitId); k++) emitId = `spawnRate${k}`;
    ids.add(emitId);
    stacks.emitter.push({ id: emitId, module: 'SpawnRate', params: emit });
    stacks.initialize.unshift({ id: n['id'], module: 'PositionFromDepth', params: pos });
  }
  const deps = new Map<unknown, unknown[]>();
  edges.forEach((e: unknown, i) => {
    if (!isObj(e) || !isObj(e['from']) || !isObj(e['to']))
      return errors.push(`edges[${i}]: expected { from: {node, port}, to: {node, port} }`);
    const f = e['from'];
    const t = e['to'];
    const name = `${String(f['node'])}.${String(f['port'])} -> ${String(t['node'])}.${String(t['port'])}`;
    if (f['port'] !== t['port'])
      return errors.push(
        `edges[${i}]: ${name} cannot become a local.* (schema v2 passes data by name: the ports must have the same name)`,
      );
    const fs = stageOf.get(f['node']);
    const ts = stageOf.get(t['node']);
    if (fs !== ts)
      return errors.push(
        `edges[${i}]: ${name}: values only flow inside one stack (${fs} -> ${ts})`,
      );
    deps.set(t['node'], [...(deps.get(t['node']) ?? []), f['node']]);
  });
  for (const stage of ['initialize', 'update'] as const) {
    const byId = new Map(stacks[stage].map((m) => [idOf(m), m]));
    const out: unknown[] = [];
    const state = new Map<unknown, 'visiting' | 'done'>();
    const visit = (m: unknown, path: unknown[]) => {
      const id = idOf(m);
      if (state.get(id) === 'done') return;
      if (state.get(id) === 'visiting') {
        errors.push(`edges: cycle ${[...path, id].map(String).join(' -> ')}`);
        return;
      }
      state.set(id, 'visiting');
      for (const d of deps.get(id) ?? []) if (byId.has(d)) visit(byId.get(d), [...path, id]);
      state.set(id, 'done');
      out.push(m);
    };
    for (const m of stacks[stage]) visit(m, []);
    stacks[stage] = out;
  }
  if (errors.length > 0) return { ok: false, errors: errors.map((e) => `v1: ${e}`) };
  return {
    ok: true,
    def: {
      schema: input['schema'],
      version: VFX_SCHEMA_VERSION,
      id: input['id'],
      name: input['name'],
      capacity: input['capacity'],
      ...stacks,
      userUpdate: input['update'],
    },
  };
}

function headerErrors(input: Record<string, unknown>): string[] {
  const errors: string[] = [];
  if (input['schema'] !== VFX_SCHEMA_ID) errors.push(`schema: expected "${VFX_SCHEMA_ID}"`);
  if (input['version'] !== VFX_SCHEMA_VERSION)
    errors.push(
      `version: expected ${VFX_SCHEMA_VERSION} (1 is converted), got ${JSON.stringify(input['version'])}`,
    );
  if (typeof input['id'] !== 'string' || !ID_RE.test(input['id']))
    errors.push('id: expected an identifier ([A-Za-z][A-Za-z0-9_]{0,31})');
  if (typeof input['name'] !== 'string') errors.push('name: expected a string');
  const cap = input['capacity'];
  if (typeof cap !== 'number' || !Number.isInteger(cap) || cap < 1 || cap > VFX_MAX_CAPACITY)
    errors.push(`capacity: expected an integer in [1, ${VFX_MAX_CAPACITY}]`);
  for (const k of VFX_STAGES)
    if (!Array.isArray(input[k])) errors.push(`${k}: expected an array of modules`);
  return errors;
}

/** Resolve one module (params, slots, attribute checks); errors start with `<stage>.<id>`. */
function resolveModule(
  m: unknown,
  stage: VfxStage,
  i: number,
  ctx: {
    blocks: ReadonlyMap<string, BlockDef>;
    modules: CustomModules;
    seen: Set<string>;
    slot: { next: number };
    /** The entries before this one in its stage. */
    earlier: readonly StackWriter[];
  },
  errors: string[],
): ResolvedModule | null {
  if (!isObj(m))
    return (errors.push(`${stage}[${i}]: expected { id, module, params?, enabled? }`), null);
  const id = m['id'];
  if (typeof id !== 'string' || !ID_RE.test(id))
    return (errors.push(`${stage}[${i}].id: expected an identifier`), null);
  const where = `${stage}.${id}`;
  if (ctx.seen.has(id)) return (errors.push(`${where}: duplicate module id "${id}"`), null);
  ctx.seen.add(id);
  let block = typeof m['module'] === 'string' ? ctx.blocks.get(m['module']) : undefined;
  if (isCustomModuleRef(m['module'])) {
    const file = ctx.modules.get(id);
    if (!file || file.path !== m['module'])
      return (errors.push(`${where}.module: custom module ${m['module']} is not loaded`), null);
    const c = customModuleBlock(id, stage, file);
    if (!c.ok) return (errors.push(...c.errors.map((e) => `${where}: ${e}`)), null);
    block = c.block;
  }
  const range = m['range'];
  if (m['module'] === VALUE_MODULE) {
    if (!isValueStage(stage))
      return (errors.push(`${where}: Value can be in initialize or update, not in ${stage}`), null);
    const r = parseValueRange(range);
    if (r === null)
      errors.push(`${where}.range: expected [min, max] (two finite numbers, min < max)`);
    block = valueBlock(id, stage, r ?? undefined);
  } else if (range !== undefined) errors.push(`${where}.range: only a Value module has a range`);
  if (!block)
    return (errors.push(`${where}.module: unknown module ${JSON.stringify(m['module'])}`), null);
  if (block.stage !== stage)
    return (
      errors.push(
        `${where}: ${blockName(block)} is a ${block.stage} module, it cannot be in ${stage}`,
      ),
      null
    );
  const enabled = m['enabled'] ?? true;
  if (typeof enabled !== 'boolean') errors.push(`${where}.enabled: expected a boolean`);
  const params = m['params'] ?? {};
  if (!isObj(params)) return (errors.push(`${where}.params: expected an object`), null);
  for (const k of Object.keys(params))
    if (!block.params.some((p) => p.name === k)) {
      const hint =
        block.positionSource && V1_SPAWN_EMITTER_PARAMS.includes(k)
          ? ' (schema v2 moved it to the emitter module SpawnRate)'
          : '';
      errors.push(`${where}.params.${k}: ${blockName(block)} has no param "${k}"${hint}`);
    }
  const raw: Record<string, ParamLiteral> = {};
  const values: Record<string, number> = {};
  const slots: Record<string, number> = {};
  const bindings: Record<string, ResolvedBinding> = {};
  const bindingReads: BlockDef['reads'][number][] = [];
  const scope: BindingScope = {
    stage,
    enabled: enabled !== false,
    local: (name) => lastLocalWriter(ctx.earlier, name),
  };
  for (const p of block.params) {
    const given = params[p.name];
    if (isParamBinding(given)) {
      const b = bindParam(id, stage, p, given, ctx.modules, scope, errors);
      if (b) {
        bindings[p.name] = b.binding;
        bindingReads.push(...b.reads);
      }
    }
    const v = paramValue(
      p,
      isParamBinding(given) ? undefined : given,
      `${where}.params.${p.name}`,
      errors,
    );
    raw[p.name] = v;
    values[p.name] = toF32(p, v);
    if (stage !== 'emitter') slots[p.name] = ctx.slot.next++;
  }
  const own = block.reads;
  const extra = bindingReads.filter((r, i) => !own.includes(r) && bindingReads.indexOf(r) === i);
  if (extra.length > 0) block = { ...block, reads: [...own, ...extra] };
  for (const a of [...block.reads, ...block.writes]) {
    const [ns, name] = a.split('.') as [string, string];
    if (ns === 'particle' && !(PARTICLE_MEMBERS as readonly string[]).includes(name))
      errors.push(`${where}: ${blockName(block)} declares unknown attribute ${a}`);
    if (a === 'particle.user' && !PARTICLE_USER_IN_KERNEL)
      errors.push(
        `${where}: ${blockName(block)} uses particle.user, but the kernel Particle has no user member yet (G2a)`,
      );
  }
  return { id, block, stage, values, raw, slots, bindings, enabled: enabled !== false };
}

/**
 * G2b: a `{bind}` / `{expr}` value of param `p`; errors `<stage>.<id>.<param>[:<column>]: ...`
 * (the column inside the expression).
 */
function bindParam(
  id: string,
  stage: VfxStage,
  p: ParamDef,
  v: ParamBinding,
  modules: CustomModules,
  scope: BindingScope,
  errors: string[],
): { binding: ResolvedBinding; reads: BlockDef['reads'][number][] } | null {
  const where = `${stage}.${id}.${p.name}`;
  if (stage !== 'initialize' && stage !== 'update')
    return (
      errors.push(`${where}: only initialize / update params can be {bind} / {expr} (${stage})`),
      null
    );
  if (p.type !== 'float' && p.type !== 'int')
    return (
      errors.push(`${where}: a ${p.type} param cannot be {bind} / {expr} (float / int)`),
      null
    );
  if (p.codegen) return (errors.push(`${where}: a codegen param cannot be {bind} / {expr}`), null);
  const r = resolveBinding(id, p.name, v, modules.get(exprKey(id, p.name))?.compiled, scope);
  if (!r.ok) {
    for (const e of r.errors)
      errors.push(`${where}${e.column !== null ? `:${e.column}` : ''}: ${e.message}`);
    return null;
  }
  return { binding: r.binding, reads: r.reads };
}

/**
 * local.*: every read needs an earlier writer in the same stack (the latest one wins). Only
 * enabled modules count (G3-0): a disabled module neither writes nor is checked. A writer that may be
 * an entry that does not resolve is no error of the reader: that entry has its own.
 */
function resolveLocals(
  stacks: Record<VfxStage, ResolvedModule[]>,
  /** Per module: the entries before it in its stage, those that do not resolve included. */
  earlierOf: ReadonlyMap<ResolvedModule, readonly StackWriter[]>,
  errors: string[],
): Map<string, LocalSource> {
  const locals = new Map<string, LocalSource>();
  for (const stage of ['initialize', 'update'] as const) {
    for (const m of stacks[stage]) {
      const earlier = earlierOf.get(m) ?? [];
      for (const p of m.enabled ? m.block.inputs : []) {
        const w = lastLocalWriter(earlier, p.name);
        if (w.kind !== 'found') {
          if (w.kind === 'missing' && p.fallback === undefined)
            errors.push(
              `${stage}.${m.id}: ${blockName(m.block)} reads local.${p.name}, but ${missingLocalReason(stage, w.disabled)}`,
            );
          continue;
        }
        const { type, name, field } = w.output;
        if (type !== p.type)
          errors.push(
            `${stage}.${m.id}: local.${p.name} is ${type} (written by ${stage}.${w.module}), ${blockName(m.block)} reads ${p.type}`,
          );
        locals.set(`${m.id}.${p.name}`, { module: w.module, port: field ?? name });
      }
    }
  }
  return locals;
}

function stackErrors(
  stacks: Record<VfxStage, ResolvedModule[]>,
  blocks: ReadonlyMap<string, BlockDef>,
): string[] {
  const errors: string[] = [];
  const list = (ms: readonly ResolvedModule[]) => ms.map((m) => m.id).join(', ') || 'none';
  const mustRun = (m: ResolvedModule | undefined, what: string) => {
    if (m && !m.enabled) errors.push(`${m.stage}.${m.id}: ${what} cannot be disabled`);
  };
  for (const m of stacks.emitter) mustRun(m, 'the emitter module');
  for (const m of stacks.render) mustRun(m, 'the render module');
  mustRun(stacks.initialize[0], 'the first initialize module (the spawn position source)');
  if (stacks.emitter.length !== 1)
    errors.push(`emitter: exactly one module is required (got ${list(stacks.emitter)})`);
  if (stacks.render.length !== 1)
    errors.push(`render: exactly one module is required (got ${list(stacks.render)})`);
  const init = stacks.initialize;
  if (!init[0]?.block.positionSource) {
    const sources = [...blocks.values()].filter((b) => b.positionSource).map((b) => b.id);
    const got = init[0] ? `, got initialize.${init[0].id} (${blockName(init[0].block)})` : '';
    errors.push(
      `initialize: the first module must be a spawn position source (${sources.join(' | ')})${got}`,
    );
  }
  for (const m of init.slice(1))
    if (m.block.positionSource)
      errors.push(`initialize.${m.id}: only the first initialize module can be a position source`);
  const kills = stacks.update.filter((m) => m.block.kills && m.enabled);
  // G2c: a slot-seeded source (FreeSpawn) re-seeds in place, so its particles need not die.
  const seedsSlot = init[0]?.block.seedsSlot === true;
  if (seedsSlot ? kills.length > 1 : kills.length !== 1)
    errors.push(
      `update: ${seedsSlot ? 'at most' : 'exactly'} one AgeAndKill (kills) module is required (got ${list(kills)}${disabledNote(stacks.update.filter((m) => m.block.kills))})`,
    );
  if (seedsSlot)
    for (const m of init)
      if (m.block.rejects && m.enabled)
        errors.push(
          `initialize.${m.id}: ${blockName(m.block)} rejects samples, which a slot-seeded source (${blockName(init[0]!.block)}) cannot take`,
        );
  if (stacks.render.length === 1)
    errors.push(
      ...trailsErrors({
        initialize: stacks.initialize,
        update: stacks.update,
        render: stacks.render[0]!,
      }),
    );
  return errors;
}

/**
 * Validate JSON-ish input (schema version 2, or version 1 through `upgradeEffectV1`) and resolve
 * it for codegen / runtime. Every error about a module starts with `<stage>.<module id>`.
 */
export function validateEffect(
  input: unknown,
  blocks: ReadonlyMap<string, BlockDef> = BLOCKS,
  modules: CustomModules = new Map(),
): ValidationResult {
  if (!isObj(input)) return { ok: false, errors: ['effect: expected an object'] };
  if (input['version'] === 1) {
    const up = upgradeEffectV1(input);
    return up.ok ? validateEffect(up.def, blocks, modules) : up;
  }
  if ('userUpdate' in input) return validateEffect(dropUserUpdate(input), blocks, modules);
  const errors = headerErrors(input);
  if (errors.length > 0) return { ok: false, errors };

  const ctx = { blocks, modules, seen: new Set<string>(), slot: { next: 0 } };
  const stacks = {} as Record<VfxStage, ResolvedModule[]>;
  const earlierOf = new Map<ResolvedModule, readonly StackWriter[]>();
  for (const stage of VFX_STAGES) {
    const list = input[stage] as unknown[];
    const writers = stackWriters(list, stage, modules, blocks);
    stacks[stage] = list.flatMap((m, i) => {
      const earlier = writers.slice(0, i);
      const r = resolveModule(m, stage, i, { ...ctx, earlier }, errors);
      if (r) earlierOf.set(r, earlier);
      return r ? [r] : [];
    });
  }
  if (ctx.slot.next > VFX_PARAM_SLOTS)
    errors.push(`params: ${ctx.slot.next} param slots used, at most ${VFX_PARAM_SLOTS}`);
  errors.push(...stackErrors(stacks, blocks));
  const locals = resolveLocals(stacks, earlierOf, errors);
  if (errors.length > 0) return { ok: false, errors };

  const paramValues = new Float32Array(VFX_PARAM_SLOTS);
  for (const stage of VFX_STAGES)
    for (const m of stacks[stage])
      for (const [k, s] of Object.entries(m.slots)) paramValues[s] = m.values[k] ?? 0;
  return {
    ok: true,
    effect: {
      def: input as unknown as EffectDef,
      emitter: stacks.emitter[0]!,
      initialize: stacks.initialize,
      update: stacks.update,
      render: stacks.render[0]!,
      locals,
      paramValues,
    },
  };
}

/**
 * A pre-G2a v2 file (`userUpdate`: the separate GLSL `update` kernel): drop `userUpdate`. The post
 * kernel still integrates `p += v * dt`; the GLSL acceleration is not carried over.
 */
export function dropUserUpdate(input: Record<string, unknown>): Record<string, unknown> {
  const rest = { ...input };
  delete rest['userUpdate'];
  return rest;
}

/** `validateEffect` that throws (built-in effects). */
export function resolveEffect(
  def: EffectDef | EffectDefV1,
  modules: CustomModules = new Map(),
): ResolvedEffect {
  const r = validateEffect(def, BLOCKS, modules);
  if (!r.ok) throw new Error(`invalid effect ${def.id}: ${r.errors.join('; ')}`);
  return r.effect;
}
