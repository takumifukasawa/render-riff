/**
 * Which curves of a timeline are colours (their channels are called r g b, not x y z), beyond the
 * params declared as `color`. A material's live params are `vec3` whatever they mean (host
 * material-live.ts), so the built-in ones go by their id and the declared ones by the mark
 * `"ui": "color"` in the material report; a mesh's own curves by the material the mesh has. One set
 * holds both: param ids, and `colourCurveKey` for the curves of a mesh. Pure.
 */
import { BUILTIN_MATERIAL_VALUES, type Scene, type SceneRegistry } from '@render-riff/scene';
import {
  createBindingResolver,
  resolveBinding,
  type TimelineAsset,
  type TimelineBindingSource,
} from '@render-riff/timeline';
import type { DeclaredParam } from '../host/protocol';
import type { MaterialsReport } from '../host/protocol/material-report';
import { isColourParam } from '../inspector/mesh-values';
import { animatableProp } from './animatable-props';
import { componentAddresses } from './edit-tracks';
import { colourCurveKey } from './view-model-rows';

const BUILTIN_COLOUR = /^material\.[^.]+\.(color|emissive)$/;

/** The declared params that are colours. */
export function colourParamIds(
  params: readonly DeclaredParam[],
  report: MaterialsReport | null,
): string[] {
  const marked = new Set(
    (report?.materials ?? []).flatMap((m) =>
      (m.declaration?.params ?? []).filter(isColourParam).map((p) => `material.${m.id}.${p.name}`),
    ),
  );
  return params
    .filter((p) => p.type === 'color' || BUILTIN_COLOUR.test(p.id) || marked.has(p.id))
    .map((p) => p.id);
}

const BUILTIN = new Set<string>(BUILTIN_MATERIAL_VALUES);

/** The curves on a param that the material of the bound mesh declares as a colour. */
export function meshColourCurves(
  asset: TimelineAsset,
  scene: Scene | null,
  director: TimelineBindingSource | undefined,
  registry: SceneRegistry,
): string[] {
  const out = new Set<string>();
  if (!scene) return [];
  const resolver = createBindingResolver(scene, director);
  for (const t of asset.tracks) {
    if (t.kind !== 'property') continue;
    for (const { curves } of t.clips)
      for (const c of curves) {
        if (!('component' in c) || c.channel === undefined) continue;
        const name = /^params\.(.+)$/.exec(c.property)?.[1];
        if (name === undefined || BUILTIN.has(name)) continue;
        const key = colourCurveKey(t.id, c.component, c.property);
        if (out.has(key)) continue;
        const id = resolveBinding(resolver, t.binding).entity;
        const entity = id === null ? undefined : resolver.entities.get(id);
        const item = entity && componentAddresses(entity).find((a) => a.address === c.component);
        if (item && animatableProp(registry, item.item, c.property)?.color) out.add(key);
      }
  }
  return [...out];
}
