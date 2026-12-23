/**
 * A lane's adjustable values as a @render-riff/params schema, generated from the resolved effect:
 *
 *   throttle               float 0..1, default 0 (or the entity's override), MIDI-bindable (spawn = base x Throttle^2)
 *   <module>.<param>       every module param that lives in the lane uniform (`Lane.vp`) or is
 *                          read by the CPU each frame (emitter trigger / rate, grid), default = the
 *                          effect's (config-overridden) value; float / int / bool are MIDI-bindable
 *                          when ranged, enums are not
 *
 * The `host*` params of the free particles' module are written by the host every frame
 * (`isHostParam`) and are not declared.
 * Params flagged `codegen` (OutputQuad.blend) are baked into the pipeline and stay effect data.
 * Schema id / registry namespace: `vfx.<lane id>` (G1d: the lane id is the scene entity's id, so
 * a global id is `vfx.<entity id>.<module id>.<param>`; default the effect id).
 */
import {
  defineParams,
  type ParamDecl,
  type ParamSchema,
  type ParamValue,
} from '@render-riff/params';
import type { ParamDef } from './blocks';
import { isHostParam } from './effects/free-particles';
import { effectModules, type ResolvedEffect, type ResolvedModule } from './schema';

import { THROTTLE_PARAM } from '@render-riff/features';

export { THROTTLE_PARAM } from '@render-riff/features';

export const laneParamsId = (laneId: string): string => `vfx.${laneId}`;

const nodes = effectModules;

function toDecl(n: ResolvedModule, p: ParamDef): ParamDecl {
  const base = {
    id: `${n.id}.${p.name}`,
    label: `${n.id} ${p.name}`,
    group: n.id,
    description: `${n.block.id}.${p.name}: ${p.doc}`,
    ...(p.unit !== undefined ? { unit: p.unit } : {}),
    liveSafe: true,
  };
  const raw = n.raw[p.name];
  switch (p.type) {
    case 'float':
    case 'int':
      return {
        ...base,
        type: p.type,
        default: raw as number,
        ...(p.min !== undefined ? { min: p.min } : {}),
        ...(p.max !== undefined ? { max: p.max } : {}),
        midi: p.min !== undefined && p.max !== undefined,
        ...(p.type === 'float' && p.color ? { color: p.color } : {}),
      };
    case 'bool':
      return { ...base, type: 'bool', default: raw as boolean, midi: true };
    case 'enum':
      return { ...base, type: 'enum', default: raw as string, options: p.options, midi: false };
  }
}

export function laneParamSchema(
  effect: ResolvedEffect,
  laneId: string = effect.def.id,
  /** Default of `throttle` (the entity's override). */
  throttle = 0,
): ParamSchema {
  const decls: ParamDecl[] = [
    {
      id: THROTTLE_PARAM,
      label: 'Throttle',
      group: 'lane',
      type: 'float',
      default: throttle,
      min: 0,
      max: 1,
      midi: true,
      liveSafe: true,
      description:
        'Spawn rate = base x Throttle^2; <= 0.01 for 1 s = asleep (no compute, no draw).',
    },
  ];
  for (const n of nodes(effect))
    for (const p of n.block.params)
      // G2b: bound = no live param
      if (!p.codegen && !n.bindings[p.name] && !isHostParam(n, p.name)) decls.push(toDecl(n, p));
  return defineParams(laneParamsId(laneId), decls);
}

/**
 * Write one node param into the resolved effect in place (raw value for the CPU, f32 for the
 * kernels' `Lane.vp`, picked up by the next `writeLaneUniform`). Returns false for unknown ids.
 */
export function applyLaneParam(effect: ResolvedEffect, id: string, value: ParamValue): boolean {
  const dot = id.indexOf('.');
  if (dot < 0) return false;
  const node = nodes(effect).find((n) => n.id === id.slice(0, dot));
  const name = id.slice(dot + 1);
  const p = node?.block.params.find((q) => q.name === name);
  if (!node || !p || p.codegen || node.bindings[name] || isHostParam(node, name)) return false;
  node.raw[name] = value as number | boolean | string;
  const f =
    p.type === 'bool'
      ? value
        ? 1
        : 0
      : p.type === 'enum'
        ? Math.max(0, p.options.indexOf(value as string))
        : (value as number);
  node.values[name] = f;
  const slot = node.slots[name];
  if (slot !== undefined) effect.paramValues[slot] = f; // emitter params live on the CPU only
  return true;
}
