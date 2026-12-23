/**
 * M1c: the declared props of a component type as the timeline editor names them: the registry's
 * props (script components), and the material values of a `mesh` (`color`, `params.<param>`), which
 * its type does not declare as props. A curve's `property` is the `key` (dots = nested data keys).
 * Record, the key markers and the row labels read a prop through `animatableProp`. Pure.
 */
import { BUILTIN_MESH_MATERIAL, type PropMeta, type SceneRegistry } from '@render-riff/scene';

const { color, roughness, metallic, emissive } = BUILTIN_MESH_MATERIAL;

const MESH_PROPS: readonly PropMeta[] = [
  { key: 'color', kind: 'color', label: 'Colour', default: color },
  {
    key: 'params.roughness',
    kind: 'number',
    label: 'Roughness',
    default: roughness,
    min: 0,
    max: 1,
  },
  { key: 'params.metallic', kind: 'number', label: 'Metallic', default: metallic, min: 0, max: 1 },
  { key: 'params.emissive', kind: 'color', label: 'Emissive', default: emissive },
];

/** The prop `key` of component type `type` (undefined: not declared). */
export function animatableProp(
  registry: SceneRegistry,
  type: string,
  key: string,
): PropMeta | undefined {
  return (
    registry.components.get(type)?.props?.find((m) => m.key === key) ??
    (type === 'mesh' ? MESH_PROPS.find((m) => m.key === key) : undefined)
  );
}
