/**
 * M1c: the props of a component as the timeline editor names them: the registry's props (script
 * components), and the material values of a `mesh` or an `sdf`, which its type does not declare as props:
 * `color`, `params.<param>`, and (M2b-3) the params its material's shader declares. A curve's
 * `property` is the `key` (dots = nested data keys). Record, the key markers, `+ Track` and the row
 * labels read a prop through here. Pure.
 */
import {
  materialAnswerOf,
  takesMaterial,
  type ComponentItem,
  type MaterialParam,
  type PropMeta,
  type SceneRegistry,
} from '@render-riff/scene';
import { isColourParam } from '../inspector/mesh-values';

export type AnimatableProp = {
  readonly key: string;
  readonly label: string;
  /** Number curves it takes: 0 = one without a channel, n = one per channel, null = none. */
  readonly channels: number | null;
  /** Its channels are r g b (else x y z w). */
  readonly color: boolean;
};

const BUILTIN: readonly AnimatableProp[] = [
  { key: 'color', label: 'Colour', channels: 3, color: true },
  { key: 'params.roughness', label: 'Roughness', channels: 0, color: false },
  { key: 'params.metallic', label: 'Metallic', channels: 0, color: false },
  { key: 'params.emissive', label: 'Emissive', channels: 3, color: true },
  { key: 'params.emissiveIntensity', label: 'Emissive Intensity', channels: 0, color: false },
];

const ofMeta = (m: PropMeta): AnimatableProp => ({
  key: m.key,
  label: m.label,
  channels: m.kind === 'number' ? 0 : m.kind === 'vec3' || m.kind === 'color' ? 3 : null,
  color: m.kind === 'color',
});

/** A flag has no value between two keys: no number curve. */
const ofParam = (p: MaterialParam): AnimatableProp => ({
  key: `params.${p.name}`,
  label: p.name,
  channels: p.type === 'bool' ? null : p.size === 1 ? 0 : p.size,
  color: isColourParam(p),
});

/** The props of component `item`. Without `data` (only its type is known) no declared param. */
export function animatableProps(
  registry: SceneRegistry,
  item: { type: string; data?: ComponentItem['data'] },
): AnimatableProp[] {
  const own = registry.components.get(item.type)?.props?.map(ofMeta) ?? [];
  if (!takesMaterial(item.type)) return own;
  const { type, data } = item;
  const declared = data && materialAnswerOf({ type, data }, registry.materials?.of)?.declaration;
  return [...own, ...BUILTIN, ...(declared?.params.map(ofParam) ?? [])];
}

/** The prop `key` of component `item` (undefined: not declared, or not known). */
export const animatableProp = (
  registry: SceneRegistry,
  item: { type: string; data?: ComponentItem['data'] },
  key: string,
): AnimatableProp | undefined => animatableProps(registry, item).find((m) => m.key === key);
