/**
 * Effect definition = graph-shaped, JSON-serializable data (decision 0008), so a node editor can
 * be put on top later without changing the runtime. Schema (version 1):
 *
 *   {
 *     "schema": "render-riff.vfx-effect", "version": 1,
 *     "id": "pointcloud", "name": "Point cloud", "capacity": 98304,
 *     "nodes": [ { "id": "spawn", "block": "SpawnFromDepth", "params": { "gridCols": 320 } }, ... ],
 *     "edges": [ { "from": { "node": "spawn", "port": "uv" },
 *                  "to":   { "node": "color", "port": "uv" } } ],
 *     "update": { "source": "vec3 update(vec3 position, ...) { ... }" }
 *   }
 *
 * - nodes: blocks from `BLOCKS` (blocks.ts); the block's stage places the node. Exactly one spawn
 *   node, one output node, one `kills` block (AgeAndKill) in update; any number of initialize /
 *   other update nodes. Execution order within a stage = node order, except that a node always
 *   runs after the nodes feeding it (edges); cycles are errors.
 * - params: by name; missing = block default. float/int are numbers in [min, max] (int must be an
 *   integer), bool is a boolean, enum is one of `options`.
 * - edges: output port -> input port of the same type, only inside one kernel: spawn+initialize
 *   (the spawn kernel) or update. Values do not persist between kernels (write an attribute).
 *   An input has at most one edge; an unconnected input uses its same-named param / fallback.
 * - update.source: the lane's editable GLSL `update` fragment (vfxUpdate template, see
 *   crates/shader-compiler/README.md). It runs before the update-stage blocks.
 */
import { trailsErrors } from './blocks-trails';
import { BLOCKS, VFX_STAGES, type BlockDef, type ParamDef, type VfxStage } from './blocks';

export const VFX_SCHEMA_ID = 'render-riff.vfx-effect';
export const VFX_SCHEMA_VERSION = 1;
/** Kernels are 1-D dispatches of 64: 65535 workgroups. */
export const VFX_MAX_CAPACITY = 65_535 * 64;
/** Float slots in the lane uniform for node params (`Lane.vp`). */
export const VFX_PARAM_SLOTS = 64;
const ID_RE = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const MAX_SOURCE = 64 * 1024;

export type ParamValue = number | boolean | string;

export interface EffectNode {
  id: string;
  block: string;
  params?: Record<string, ParamValue>;
}

export interface PortRef {
  node: string;
  port: string;
}

export interface EffectEdge {
  from: PortRef;
  to: PortRef;
}

export interface EffectDef {
  schema: typeof VFX_SCHEMA_ID;
  version: typeof VFX_SCHEMA_VERSION;
  id: string;
  name: string;
  capacity: number;
  nodes: EffectNode[];
  edges: EffectEdge[];
  update: { source: string };
}

export interface ResolvedNode {
  id: string;
  block: BlockDef;
  stage: VfxStage;
  /** Every param of the block, as the f32 the kernel sees (bool 0/1, enum = index). */
  values: Record<string, number>;
  /** Raw (validated) values, defaults filled. */
  raw: Record<string, ParamValue>;
  /** Param name -> slot in `Lane.vp`. */
  slots: Record<string, number>;
}

export interface ResolvedEffect {
  def: EffectDef;
  spawn: ResolvedNode;
  initialize: ResolvedNode[];
  update: ResolvedNode[];
  output: ResolvedNode;
  /** `"<node>.<input port>"` -> source port. */
  inputs: ReadonlyMap<string, PortRef>;
  /** Initial `Lane.vp` contents. */
  paramValues: Float32Array;
}

export type ValidationResult =
  { ok: true; effect: ResolvedEffect } | { ok: false; errors: string[] };

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function paramValue(p: ParamDef, v: unknown, where: string, errors: string[]): ParamValue {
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

function toF32(p: ParamDef, v: ParamValue): number {
  if (p.type === 'bool') return v ? 1 : 0;
  if (p.type === 'enum') return Math.max(0, p.options.indexOf(v as string));
  return v as number;
}

const kernelOf = (s: VfxStage): string =>
  s === 'spawn' || s === 'initialize' ? 'spawn' : s === 'update' ? 'update' : 'output';

/** Validate JSON-ish input against schema version 1 and resolve it for codegen / runtime. */
export function validateEffect(
  input: unknown,
  blocks: ReadonlyMap<string, BlockDef> = BLOCKS,
): ValidationResult {
  const errors: string[] = [];
  if (!isObj(input)) return { ok: false, errors: ['effect: expected an object'] };
  if (input['schema'] !== VFX_SCHEMA_ID) errors.push(`schema: expected "${VFX_SCHEMA_ID}"`);
  if (input['version'] !== VFX_SCHEMA_VERSION)
    errors.push(`version: expected ${VFX_SCHEMA_VERSION}, got ${JSON.stringify(input['version'])}`);
  if (typeof input['id'] !== 'string' || !ID_RE.test(input['id']))
    errors.push('id: expected an identifier ([A-Za-z][A-Za-z0-9_]{0,31})');
  if (typeof input['name'] !== 'string') errors.push('name: expected a string');
  const cap = input['capacity'];
  if (typeof cap !== 'number' || !Number.isInteger(cap) || cap < 1 || cap > VFX_MAX_CAPACITY)
    errors.push(`capacity: expected an integer in [1, ${VFX_MAX_CAPACITY}]`);
  const update = input['update'];
  if (!isObj(update) || typeof update['source'] !== 'string' || update['source'].length === 0)
    errors.push('update.source: expected a non-empty GLSL string');
  else if (update['source'].length > MAX_SOURCE) errors.push('update.source: too long');
  const rawNodes = input['nodes'];
  const rawEdges = input['edges'];
  if (!Array.isArray(rawNodes)) errors.push('nodes: expected an array');
  if (!Array.isArray(rawEdges)) errors.push('edges: expected an array');
  if (!Array.isArray(rawNodes) || !Array.isArray(rawEdges)) return { ok: false, errors };

  const nodes = new Map<string, ResolvedNode>();
  let slot = 0;
  rawNodes.forEach((n: unknown, i) => {
    const where = `nodes[${i}]`;
    if (!isObj(n)) return errors.push(`${where}: expected an object`);
    const id = n['id'];
    if (typeof id !== 'string' || !ID_RE.test(id))
      return errors.push(`${where}.id: expected an identifier`);
    if (nodes.has(id)) return errors.push(`${where}.id: duplicate node id "${id}"`);
    const block = typeof n['block'] === 'string' ? blocks.get(n['block']) : undefined;
    if (!block) return errors.push(`${where}.block: unknown block ${JSON.stringify(n['block'])}`);
    const params = n['params'] ?? {};
    if (!isObj(params)) return errors.push(`${where}.params: expected an object`);
    for (const k of Object.keys(params))
      if (!block.params.some((p) => p.name === k))
        errors.push(`${where}.params.${k}: ${block.id} has no param "${k}"`);
    const raw: Record<string, ParamValue> = {};
    const values: Record<string, number> = {};
    const slots: Record<string, number> = {};
    for (const p of block.params) {
      const v = paramValue(p, params[p.name], `${where}.params.${p.name}`, errors);
      raw[p.name] = v;
      values[p.name] = toF32(p, v);
      slots[p.name] = slot++;
    }
    nodes.set(id, { id, block, stage: block.stage, values, raw, slots });
  });
  if (slot > VFX_PARAM_SLOTS)
    errors.push(`params: ${slot} param slots used, at most ${VFX_PARAM_SLOTS}`);

  const byStage = (s: VfxStage) => [...nodes.values()].filter((n) => n.stage === s);
  if (byStage('spawn').length !== 1) errors.push('nodes: exactly one spawn node is required');
  if (byStage('output').length !== 1) errors.push('nodes: exactly one output node is required');
  if (byStage('update').filter((n) => n.block.kills).length !== 1)
    errors.push('nodes: exactly one AgeAndKill (kills) node is required in update');

  const inputs = new Map<string, PortRef>();
  const deps = new Map<string, Set<string>>();
  rawEdges.forEach((e: unknown, i) => {
    const where = `edges[${i}]`;
    if (!isObj(e) || !isObj(e['from']) || !isObj(e['to']))
      return errors.push(`${where}: expected { from: {node, port}, to: {node, port} }`);
    const f = e['from'];
    const t = e['to'];
    const src = typeof f['node'] === 'string' ? nodes.get(f['node']) : undefined;
    const dst = typeof t['node'] === 'string' ? nodes.get(t['node']) : undefined;
    if (!src) return errors.push(`${where}.from.node: unknown node ${JSON.stringify(f['node'])}`);
    if (!dst) return errors.push(`${where}.to.node: unknown node ${JSON.stringify(t['node'])}`);
    const out = src.block.outputs.find((p) => p.name === f['port']);
    const inp = dst.block.inputs.find((p) => p.name === t['port']);
    if (!out)
      return errors.push(`${where}.from.port: ${src.block.id} has no output ${String(f['port'])}`);
    if (!inp)
      return errors.push(`${where}.to.port: ${dst.block.id} has no input ${String(t['port'])}`);
    if (out.type !== inp.type)
      return errors.push(`${where}: type mismatch ${out.type} -> ${inp.type}`);
    if (kernelOf(src.stage) !== kernelOf(dst.stage) || src.id === dst.id)
      return errors.push(
        `${where}: ${src.stage} -> ${dst.stage} edges are not allowed (values only flow inside one kernel: spawn+initialize, or update)`,
      );
    if (VFX_STAGES.indexOf(src.stage) > VFX_STAGES.indexOf(dst.stage))
      return errors.push(`${where}: edge goes backwards (${src.stage} -> ${dst.stage})`);
    const key = `${dst.id}.${inp.name}`;
    if (inputs.has(key)) return errors.push(`${where}: input ${key} already connected`);
    inputs.set(key, { node: src.id, port: out.name });
    const d = deps.get(dst.id) ?? new Set<string>();
    d.add(src.id);
    deps.set(dst.id, d);
  });
  for (const n of nodes.values()) {
    for (const p of n.block.inputs) {
      const connected = inputs.has(`${n.id}.${p.name}`);
      const hasParam = n.block.params.some((q) => q.name === p.name);
      if (!connected && !hasParam && p.fallback === undefined)
        errors.push(`nodes.${n.id}: input "${p.name}" must be connected`);
    }
  }

  // Order inside each stage: declaration order, dependencies first; cycles are errors.
  const ordered = (list: ResolvedNode[]): ResolvedNode[] => {
    const out: ResolvedNode[] = [];
    const state = new Map<string, 'visiting' | 'done'>();
    const visit = (n: ResolvedNode, path: string[]) => {
      if (state.get(n.id) === 'done') return;
      if (state.get(n.id) === 'visiting') {
        errors.push(`edges: cycle ${[...path, n.id].join(' -> ')}`);
        return;
      }
      state.set(n.id, 'visiting');
      for (const d of deps.get(n.id) ?? []) {
        const dn = nodes.get(d);
        if (dn && dn.stage === n.stage) visit(dn, [...path, n.id]);
      }
      state.set(n.id, 'done');
      out.push(n);
    };
    for (const n of list) visit(n, []);
    return out;
  };
  const initialize = ordered(byStage('initialize'));
  const updateNodes = ordered(byStage('update'));
  if (byStage('output').length === 1)
    errors.push(
      ...trailsErrors({ initialize, update: updateNodes, output: byStage('output')[0]! }),
    );
  if (errors.length > 0) return { ok: false, errors };

  const paramValues = new Float32Array(VFX_PARAM_SLOTS);
  for (const n of nodes.values())
    for (const [k, s] of Object.entries(n.slots)) paramValues[s] = n.values[k] ?? 0;
  return {
    ok: true,
    effect: {
      def: input as unknown as EffectDef,
      spawn: byStage('spawn')[0]!,
      initialize,
      update: updateNodes,
      output: byStage('output')[0]!,
      inputs,
      paramValues,
    },
  };
}

/** `validateEffect` that throws (built-in effects). */
export function resolveEffect(def: EffectDef): ResolvedEffect {
  const r = validateEffect(def);
  if (!r.ok) throw new Error(`invalid effect ${def.id}: ${r.errors.join('; ')}`);
  return r.effect;
}
