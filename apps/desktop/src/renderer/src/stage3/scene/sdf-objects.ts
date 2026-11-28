/**
 * SDF objects of the rendered scene (T416): every entity with an `sdf` component (not
 * `enabled: false`) in both layers (authored, then runtime), as the render-graph SDF pass's
 * inputs (`SdfObjectInput`: map file, world matrix, proxy half extents, linear colour). Pure (no
 * GPU). Rebuilt only when the scene mirror's revision changes; `files` = the distinct map files
 * referenced (what the engine side compiles, host/sdf-maps.ts).
 */
import { srgbToLinear } from '@render-riff/gpu-pass';
import type { SdfObjectInput } from '@render-riff/render-graph/standard';
import { componentEnabled, findByComponent, worldMatrices, type Scene } from '@render-riff/scene';
import type { MeshSceneSource } from './mesh-instances';

export type SdfObjects = {
  list: SdfObjectInput[];
  /** Distinct map files referenced by drawn objects, in first-use order. */
  files: string[];
  /** Mirror revision the list was built from (-1 never, -2 "no source"). */
  revision: number;
  rebuilds: number;
};

export function createSdfObjects(): SdfObjects {
  return { list: [], files: [], revision: -1, rebuilds: 0 };
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

function packLayer(out: SdfObjectInput[], scene: Scene): void {
  const found = findByComponent(scene, 'sdf');
  if (found.length === 0) return;
  const world = worldMatrices(scene);
  for (const { entity, component } of found) {
    if (!componentEnabled(component)) continue;
    const w = world.get(entity.id);
    if (!w) continue; // parent cycle (refused by validation)
    const c = component.color;
    out.push({
      map: component.map,
      model: w,
      halfSize: [component.size[0], component.size[1], component.size[2]],
      color: [
        srgbToLinear(clamp01(c[0])),
        srgbToLinear(clamp01(c[1])),
        srgbToLinear(clamp01(c[2])),
      ],
    });
  }
}

/** Rebuild from `src` when its revision changed. True = rebuilt. */
export function syncSdfObjects(o: SdfObjects, src: MeshSceneSource | null): boolean {
  if (!src) {
    if (o.revision === -2) return false;
    o.list = [];
    o.files = [];
    o.revision = -2;
    o.rebuilds++;
    return true;
  }
  if (src.revision === o.revision) return false;
  const list: SdfObjectInput[] = [];
  packLayer(list, src.scene);
  packLayer(list, src.runtime);
  o.list = list;
  o.files = [...new Set(list.map((x) => x.map))];
  o.revision = src.revision;
  o.rebuilds++;
  return true;
}
