/**
 * Which curves of a timeline are colours (their channels are called r g b, not x y z). A param of a
 * material or a post pass is a `vec3` whatever it means, so its declaration carries the mark
 * `"ui": "color"` (`DeclaredParam.ui`); a mesh's own curves go by the material the mesh has. One set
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
import { isColourParam } from '../inspector/mesh-values';
import { animatableProp } from './animatable-props';
import { componentAddresses } from './edit-tracks';
import { colourCurveKey } from './view-model-rows';

/** The declared params that are colours: by type, or by the mark their declaration carries. */
export const colourParamIds = (params: readonly DeclaredParam[]): string[] =>
  params
    .filter(
      ({ type, ui, range }) =>
        type === 'color' || isColourParam({ ui, min: range?.min ?? null, max: range?.max ?? null }),
    )
    .map((p) => p.id);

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
