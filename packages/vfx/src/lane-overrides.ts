/**
 * Per-entity overrides of a lane's live params (pure). A scene's `particles` component may give its
 * entity other values than the effect file (`data.params`, `data.throttle`); they become the
 * DEFAULTS of the lane's ParamSet (effect file < override < live value < timeline hold).
 *
 * The scene is data the effect knows nothing about (the file may have been edited since), so an
 * override that does not fit is dropped with a reason and never throws. Only live params can be
 * overridden: what `laneParamSchema` declares, i.e. no `codegen` param, no `{bind}` / `{expr}` and
 * no `host*` param of the free particles' module.
 * The app's lane config (`effectForLane` / `parseLaneConfig`) stays strict.
 */
import type { LaneConfigEntry } from '@render-riff/features';
import type { ParamDecl } from '@render-riff/params';
import { blockName } from './custom-module';
import { isHostParam } from './effects/free-particles';
import { laneParamSchema, THROTTLE_PARAM } from './lane-params';
import { effectModules, type ParamLiteral, type ResolvedEffect } from './schema';

export type LaneOverrides = {
  /** `{"<module id>": {"<param>": value}}`. */
  params?: LaneConfigEntry['params'];
  /** 0..1; absent = 0. */
  throttle?: number;
};

export type DroppedLaneOverride = {
  /** `<module id>.<param>`, `<module id>` (not an object) or `throttle`. */
  id: string;
  value: unknown;
  reason: string;
};

export type FilteredLaneOverrides = {
  /** Lane param id (`<module id>.<param>` / `throttle`) -> value. */
  applied: ReadonlyMap<string, ParamLiteral>;
  dropped: DroppedLaneOverride[];
};

/** Which of `overrides` fit the live params of `effect` now. */
export function filterLaneOverrides(
  effect: ResolvedEffect,
  overrides: LaneOverrides,
): FilteredLaneOverrides {
  const schema = laneParamSchema(effect);
  const applied = new Map<string, ParamLiteral>();
  const dropped: DroppedLaneOverride[] = [];
  const take = (id: string, value: unknown): void => {
    const decl = schema.get(id);
    const reason = decl ? valueProblem(decl, value) : notLiveReason(effect, id);
    if (reason === null) applied.set(id, value as ParamLiteral);
    else dropped.push({ id, value, reason });
  };
  if (overrides.throttle !== undefined) take(THROTTLE_PARAM, overrides.throttle);
  for (const [module, values] of Object.entries(overrides.params ?? {})) {
    if (typeof values !== 'object' || values === null)
      dropped.push({ id: module, value: values, reason: 'expected {"<param>": value}' });
    else for (const [name, v] of Object.entries(values)) take(`${module}.${name}`, v);
  }
  return { applied, dropped };
}

/** Same rules as the effect file's own values: out of range is an error, not clamped. */
function valueProblem(d: ParamDecl, v: unknown): string | null {
  switch (d.type) {
    case 'float':
    case 'int':
      if (typeof v !== 'number' || !Number.isFinite(v)) return 'expected a number';
      if (d.type === 'int' && !Number.isInteger(v)) return 'expected an integer';
      return (d.min !== undefined && v < d.min) || (d.max !== undefined && v > d.max)
        ? `${v} is out of range [${d.min ?? '-inf'}, ${d.max ?? 'inf'}]`
        : null;
    case 'bool':
      return typeof v === 'boolean' ? null : 'expected a boolean';
    case 'enum':
      return typeof v === 'string' && d.options.includes(v)
        ? null
        : `expected one of ${d.options.join(' | ')}`;
    default:
      return `a ${d.type} param cannot be overridden`;
  }
}

function notLiveReason(effect: ResolvedEffect, id: string): string {
  const dot = id.indexOf('.');
  const module = id.slice(0, dot);
  const name = id.slice(dot + 1);
  const m = effectModules(effect).find((x) => x.id === module);
  if (!m) return `effect ${effect.def.id} has no module "${module}"`;
  const p = m.block.params.find((x) => x.name === name);
  if (!p) return `${blockName(m.block)} has no param "${name}"`;
  if (isHostParam(m, name)) return 'the param is written by the host every frame';
  return p.codegen
    ? 'the param is compiled into the shader (change it in the effect file)'
    : 'the param is bound by {bind} / {expr} in the effect file';
}
