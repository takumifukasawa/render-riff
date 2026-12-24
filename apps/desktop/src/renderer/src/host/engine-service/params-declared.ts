/**
 * TB7b (decision 0029 §6, X1): the output's answer to `params.declared`: every param the backend
 * declares now, as plain data. The sources are given by the caller (host/engine-service/timeline.ts
 * wires the host post registry, `panic.*` and the stage-3 view's registry), so this module imports
 * no render host. Plain functions.
 */
import {
  getParam,
  isMidiBindable,
  listParams,
  resolveParam,
  type ParamDecl,
  type ParamRegistry,
  type ParamSet,
  type ParamValue,
} from '@render-riff/params';
import type { DeclaredParam } from '../protocol';

/** Where params come from: whole registries, and sets under a fixed prefix (`panic`). */
export type DeclaredParamSources = {
  registries: readonly (ParamRegistry | null | undefined)[];
  sets: readonly { prefix: string; set: ParamSet }[];
};

const TUPLE: Partial<Record<ParamDecl['type'], number>> = { vec2: 2, vec3: 3, color: 3 };

/** One declaration as `params.declared` lists it. */
export function declaredParam(id: string, decl: ParamDecl, value: ParamValue): DeclaredParam {
  const d = decl as ParamDecl & { min?: number; max?: number };
  const range =
    d.type === 'bool' || d.type === 'enum'
      ? null
      : d.min === undefined && d.max === undefined
        ? null
        : {
            ...(d.min !== undefined ? { min: d.min } : {}),
            ...(d.max !== undefined ? { max: d.max } : {}),
          };
  return {
    id,
    type: decl.type,
    range,
    tuple: TUPLE[decl.type] ?? 0,
    ...(decl.type === 'vec3' && decl.ui !== undefined ? { ui: decl.ui } : {}),
    ...(isMidiBindable(decl) ? { midi: true as const } : {}),
    ...(decl.type === 'enum' ? { options: [...decl.options] } : {}),
    value: Array.isArray(value) ? [...(value as readonly number[])] : value,
  };
}

/** Every declared param, sorted by id; an id met twice is listed once (the first source wins). */
export function listDeclaredParams(src: DeclaredParamSources): DeclaredParam[] {
  const out = new Map<string, DeclaredParam>();
  for (const r of src.registries) {
    if (!r) continue;
    for (const p of listParams(r))
      if (!out.has(p.id))
        out.set(p.id, declaredParam(p.id, p.decl, getParam(p.set, p.decl.id as never)));
  }
  // FU3: the second ids too, marked: a track that names one still finds its range and value
  for (const r of src.registries)
    for (const [id, aliasOf] of r?.aliases ?? []) {
      const hit = resolveParam(r!, id);
      if (!hit || out.has(id)) continue;
      const value = getParam(hit.set, hit.param as never);
      out.set(id, { ...declaredParam(id, hit.decl, value), aliasOf });
    }
  for (const { prefix, set } of src.sets)
    for (const decl of set.schema.params) {
      const id = `${prefix}.${decl.id}`;
      if (!out.has(id)) out.set(id, declaredParam(id, decl, getParam(set, decl.id as never)));
    }
  return [...out.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
