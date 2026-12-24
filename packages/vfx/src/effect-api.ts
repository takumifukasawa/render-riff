/**
 * G1c (decision 0043 #12, plan f4-node-graph P7): the pure part of the `vfx.*` API. An effect file
 * is edited as a JSON document (doc-ops `set / insert / remove`); every candidate is checked here
 * the same way the lanes load it (`parseEffectFile`) plus the WGSL codegen of its kernels, without
 * a GPU, so `vfx.check` never touches the running output. `vfxBlocksInfo` is the machine-readable
 * catalogue of modules, attributes, params and the stack constraints.
 */
import { FREE_PARTICLES_LANE_ID } from '@render-riff/features';
import { isMidiBindable, type ColorChannel, type ParamDecl } from '@render-riff/params';
import {
  BLOCKS,
  PARTICLE_MEMBERS,
  VFX_STAGES,
  type BlockDef,
  type ParamDef,
  type VfxStage,
} from './blocks';
import { VALUE_STAGES, valueBlock } from './blocks-value';
import { generateLaneShaders } from './codegen';
import type { CustomModules } from './custom-module';
import { BUILTIN_EFFECTS } from './effects';
import { FREE_PARTICLES_VFX, freeLookParamId } from './effects/free-particles';
import { FREE_PARTICLES_EFFECT_ID, PROJECT_SEEDED_EFFECT_IDS } from './effects/project-seeds';
import {
  EFFECT_FILE_SUFFIX,
  VFX_EFFECTS_DIR,
  effectFileName,
  parseEffectFile,
} from './effect-file';
import { filterLaneOverrides, type LaneOverrides } from './lane-overrides';
import { laneParamSchema, laneParamsId } from './lane-params';
import { PARAM_BINDS } from './param-expr';
import {
  VFX_MAX_CAPACITY,
  VFX_PARAM_SLOTS,
  VFX_SCHEMA_ID,
  VFX_SCHEMA_VERSION,
  resolveEffect,
  type EffectDef,
  type ResolvedEffect,
} from './schema';

/** The text of an effect file (2-space JSON + newline, as the built-in files). */
export function serializeEffectFile(doc: unknown): string {
  return `${JSON.stringify(doc, null, 2)}\n`;
}

export type EffectDocCheck =
  { ok: true; def: EffectDef; text: string } | { ok: false; errors: string[] };

/**
 * Check effect document `doc` as file `vfx/<name>.vfx.json`: the file validation the lanes run
 * (errors `vfx/<file>: <stage>.<module>: ...`), then the WGSL codegen of its kernels (`codegen:`).
 * Pure: no GPU, no lane.
 */
export function checkEffectDoc(
  name: string,
  doc: unknown,
  modules: CustomModules = new Map(),
): EffectDocCheck {
  let file: string;
  try {
    file = effectFileName(name);
  } catch (e) {
    return {
      ok: false,
      errors: [`${VFX_EFFECTS_DIR}/${name}${EFFECT_FILE_SUFFIX}: ${(e as Error).message}`],
    };
  }
  const text = serializeEffectFile(doc);
  const r = parseEffectFile(file, text, undefined, modules);
  if (!r.ok) return r;
  try {
    generateLaneShaders(resolveEffect(r.def, modules));
  } catch (e) {
    return { ok: false, errors: [`${VFX_EFFECTS_DIR}/${file}: codegen: ${(e as Error).message}`] };
  }
  return { ok: true, def: r.def, text };
}

/** The effect `vfx.create` writes: a copy of built-in or free-particles `from` (default `pointcloud`) as `id`. */
export function effectTemplate(id: string, from = 'pointcloud', name = id): EffectDef {
  const base =
    BUILTIN_EFFECTS.get(from) ?? (from === FREE_PARTICLES_EFFECT_ID ? FREE_PARTICLES_VFX : null);
  if (!base)
    throw new Error(`no built-in effect "${from}" (${PROJECT_SEEDED_EFFECT_IDS.join(', ')})`);
  return { ...(JSON.parse(JSON.stringify(base)) as EffectDef), id, name };
}

/** The ids of a lane's params (relative to `vfx.<lane>`): throttle + `<module id>.<param>`. */
export function effectParamIds(def: EffectDef, modules: CustomModules = new Map()): string[] {
  return laneParamSchema(resolveEffect(def, modules), def.id).params.map((p) => p.id);
}

/**
 * A timeline / MIDI binding of a param id (`vfx.<lane>.<module>.<param>`). `midi`: a MIDI slot,
 * which only moves a MIDI-bindable param (a timeline track writes any).
 */
export type VfxBinding = { source: string; id: string; midi?: true };

/**
 * The bindings that name a param of lane `lanes[i]` that effect `def` does not have (a module
 * removed or renamed): one warning per binding, `<source>: <id> names no param of ...`.
 *
 * The free particles also have second ids, `vfx.free-particles.pointSize` / `.opacity` (FU3): they
 * need the render module `OutputFreePoint`, whatever the lanes are called. `.world.*` are not the
 * effect's params.
 */
export function danglingVfxBindings(
  lanes: readonly string[],
  def: EffectDef,
  bindings: readonly VfxBinding[],
  /** The compiled module files / `{expr}` params of `def` (G2a / G2b). */
  modules: CustomModules = new Map(),
): string[] {
  const ids = new Set(effectParamIds(def, modules));
  const out: string[] = [];
  const second = (id: string): boolean =>
    def.id === FREE_PARTICLES_EFFECT_ID &&
    id.startsWith(`${laneParamsId(FREE_PARTICLES_LANE_ID)}.`);
  if (lanes.length > 0)
    for (const b of bindings) {
      if (!second(b.id)) continue;
      const to = freeLookParamId(b.id, FREE_PARTICLES_LANE_ID, def);
      if (to === b.id) continue; // throttle, world.*: there whatever the effect has
      if (to !== null && ids.has(to.slice(laneParamsId(FREE_PARTICLES_LANE_ID).length + 1)))
        continue;
      out.push(
        `${b.source}: ${b.id} names no param of effect ${def.id}; the binding does nothing until the render module OutputFreePoint with that live param is back`,
      );
    }
  for (const lane of lanes) {
    const prefix = `${laneParamsId(lane)}.`;
    for (const b of bindings) {
      if (!b.id.startsWith(prefix) || second(b.id)) continue;
      const rel = b.id.slice(prefix.length);
      if (ids.has(rel)) continue;
      out.push(
        `${b.source}: ${b.id} names no param of lane ${lane} (effect ${def.id}); the binding does nothing until a module "${rel.split('.')[0]}" with that param is back`,
      );
    }
  }
  return out;
}

/** An entity that runs the effect, with the values its scene component saves. */
export type VfxEffectEntity = LaneOverrides & { id: string };

/**
 * The MIDI slots an edit disconnects from a param that stays: `after` has it, but MIDI can no longer
 * drive it (a `Value` whose `range` was removed). `before`: null = not known, every such slot counts.
 */
export function midiLostByEdit(
  lanes: readonly string[],
  before: ResolvedEffect | null,
  after: ResolvedEffect,
  bindings: readonly VfxBinding[],
): string[] {
  const out: string[] = [];
  const was = before && laneParamSchema(before);
  const is = laneParamSchema(after);
  const deaf = (d: ParamDecl | undefined): boolean => d !== undefined && !isMidiBindable(d);
  for (const lane of lanes) {
    const prefix = `${laneParamsId(lane)}.`;
    for (const b of bindings) {
      if (!b.midi || !b.id.startsWith(prefix)) continue;
      const rel = b.id.slice(prefix.length);
      if (!deaf(is.get(rel)) || deaf(was?.get(rel))) continue;
      out.push(
        `${b.source}: ${b.id} has no range now, so MIDI cannot drive it; the slot does nothing until "${rel.split('.')[0]}" has a range again ("range": [min, max]) or the slot is put on another param`,
      );
    }
  }
  return out;
}

/** The saved overrides of `entities` that fit `before` (null: not known) and not `after`. */
export function overridesLostByEdit(
  entities: readonly VfxEffectEntity[],
  before: ResolvedEffect | null,
  after: ResolvedEffect,
): string[] {
  return entities.flatMap((e) => {
    const had = before && filterLaneOverrides(before, e).applied;
    return filterLaneOverrides(after, e)
      .dropped.filter((d) => !had || had.has(d.id))
      .map(
        (d) =>
          `entity ${e.id}: its own value ${d.id} = ${JSON.stringify(d.value)} is ignored now: ${d.reason}; the entity uses the effect's value`,
      );
  });
}

export type VfxParamInfo = {
  name: string;
  type: ParamDef['type'];
  doc: string;
  unit?: string;
  default: number | boolean | string;
  min?: number;
  max?: number;
  options?: readonly string[];
  /** Baked into the kernels: not a live lane param (changing it rebuilds the lane). */
  codegen?: true;
  /** One channel of a linear RGB colour: the module's params with this `name` are one colour. */
  color?: ColorChannel;
};

export type VfxModuleInfo = {
  module: string;
  stage: VfxStage;
  doc: string;
  reads: readonly string[];
  writes: readonly string[];
  inputs: { name: string; type: string; optional: boolean }[];
  outputs: { name: string; type: string }[];
  params: VfxParamInfo[];
  positionSource?: true;
  kills?: true;
  rejects?: true;
};

export type VfxBlocksInfo = {
  schema: { id: string; version: number };
  stages: readonly VfxStage[];
  attributes: string[];
  /**
   * G2b: the names a `{bind}` param value takes (also usable inside `{expr}`). VX1: `local.<name>`
   * is one too, see the constraint `params.local`.
   */
  binds: { name: string; doc: string }[];
  /** One entry per module, except `Value` (VX1): one per stage it can be in. */
  modules: VfxModuleInfo[];
  limits: { paramSlots: number; maxCapacity: number };
  /** Machine-readable stack rules (`rule` is a stable key; `text` says it in words). */
  constraints: { rule: string; text: string }[];
  /** The built-in effects `vfx.create {from}` copies. */
  builtins: string[];
};

function paramInfo(p: ParamDef): VfxParamInfo {
  return {
    name: p.name,
    type: p.type,
    doc: p.doc,
    ...(p.unit !== undefined ? { unit: p.unit } : {}),
    default: p.default,
    ...('min' in p && p.min !== undefined ? { min: p.min } : {}),
    ...('max' in p && p.max !== undefined ? { max: p.max } : {}),
    ...(p.type === 'enum' ? { options: p.options } : {}),
    ...(p.codegen ? { codegen: true as const } : {}),
    ...(p.type === 'float' && p.color ? { color: p.color } : {}),
  };
}

function moduleInfo(b: BlockDef): VfxModuleInfo {
  return {
    module: b.id,
    stage: b.stage,
    doc: b.doc,
    reads: b.reads,
    writes: b.writes,
    inputs: b.inputs.map((i) => ({
      name: i.name,
      type: i.type,
      optional: i.fallback !== undefined,
    })),
    outputs: b.outputs.map((o) => ({ name: o.name, type: o.type })),
    params: b.params.map(paramInfo),
    ...(b.positionSource ? { positionSource: true as const } : {}),
    ...(b.kills ? { kills: true as const } : {}),
    ...(b.rejects ? { rejects: true as const } : {}),
  };
}

/** `vfx.blocks`: every module with its attributes, params (doc, unit, range) and the stack rules. */
export function vfxBlocksInfo(blocks: ReadonlyMap<string, BlockDef> = BLOCKS): VfxBlocksInfo {
  const sources = [...blocks.values()].filter((b) => b.positionSource).map((b) => b.id);
  const kills = [...blocks.values()].filter((b) => b.kills).map((b) => b.id);
  return {
    schema: { id: VFX_SCHEMA_ID, version: VFX_SCHEMA_VERSION },
    stages: VFX_STAGES,
    attributes: PARTICLE_MEMBERS.map((m) => `particle.${m}`),
    binds: Object.entries(PARAM_BINDS).map(([name, b]) => ({ name, doc: b.doc })),
    modules: [...blocks.values(), ...VALUE_STAGES.map((s) => valueBlock('<id>', s))].map(
      moduleInfo,
    ),
    limits: { paramSlots: VFX_PARAM_SLOTS, maxCapacity: VFX_MAX_CAPACITY },
    constraints: [
      { rule: 'emitter.count', text: 'emitter: exactly one module' },
      { rule: 'render.count', text: 'render: exactly one module' },
      {
        rule: 'initialize.first.positionSource',
        text: `initialize: the first module is a spawn position source (${sources.join(' | ')}); no other initialize module is one`,
      },
      { rule: 'update.kills', text: `update: exactly one kills module (${kills.join(' | ')})` },
      {
        rule: 'local.writtenBefore',
        text: 'a module that reads local.<name> needs an earlier enabled module of the same stage that writes it (same type), unless the input is optional; the last writer wins',
      },
      {
        rule: 'module.idUnique',
        text: 'module ids are unique in the effect ([A-Za-z][A-Za-z0-9_]{0,31})',
      },
      {
        rule: 'module.stage',
        text: 'a module sits in the stage its catalogue entry names (Value has two entries: initialize and update)',
      },
      {
        rule: 'module.enabled',
        text: 'a module may have "enabled": false (default true): it emits no call but keeps its param validation, slots and live params; local.<name> writers, the kills module and the trails rules (AllocStrip / EmitTrailEvents) count enabled modules only; the emitter, render and first initialize module cannot be disabled',
      },
      {
        rule: 'params.slots',
        text: `the params of the initialize / update / render modules use at most ${VFX_PARAM_SLOTS} slots (one per param)`,
      },
      { rule: 'capacity.range', text: `capacity: an integer in [1, ${VFX_MAX_CAPACITY}]` },
      {
        rule: 'trails.allocStrip',
        text: 'AllocStrip / EmitTrailEvents need an OutputStrip render module; exactly one AllocStrip, the last initialize module, and exactly one EmitTrailEvents in update',
      },
      {
        rule: 'params.binding',
        text: 'a float / int param of an initialize / update module may be {"bind": <name of binds>} or {"expr": "<GLSL float expression over particle.<member>, the particle.* binds, local.<name>, time, deltaTime>"}; errors name <stage>.<module>.<param>:<column>',
      },
      {
        rule: 'params.local',
        text: '{"expr"} and {"bind"} can read local.<name> when an earlier enabled module of the same stage writes it (the last writer wins): a Value module (local.<its id>), a module whose outputs list it, a custom module that writes it. {"bind": "local.<name>"} needs a float; {"expr"} takes a vecN by component (local.uv.x; alone it gives x) and a bool as a condition (local.person ? 1.0 : 0.0). Locals do not go from initialize to update (store them in particle.user). Without such a writer it is an error, except in a disabled module',
      },
      {
        rule: 'value.module',
        text: 'Value (initialize / update) writes its float param "value" to local.<its own id>. A number is a live param vfx.<entity>.<id>.value (changing it compiles nothing), usable inside expressions, e.g. {"id": "gain", "module": "Value", "range": [0, 4], "params": {"value": 1}} then {"id": "fade", "module": "Value", "params": {"value": {"expr": "local.gain * (1.0 - particle.age01)"}}} then "strength": {"expr": "2.0 * local.fade"}',
      },
      {
        rule: 'value.range',
        text: '"range": [min, max] (min < max) on a Value entry, beside "params", is the range of its number: values outside are refused, and MIDI can drive it; without it the param has no range and is no MIDI target. It does not clamp an expression. No other module takes "range"',
      },
      { rule: 'id.fileName', text: 'id equals the file name: vfx/<id>.vfx.json' },
    ],
    builtins: [...PROJECT_SEEDED_EFFECT_IDS],
  };
}
