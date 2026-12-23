/**
 * Mesh instances of the rendered scene (SC02): every entity with a `mesh` component, in both
 * layers (authored scene + runtime), sorted by shape (M1a: `cube` / `sphere` / `plane`, gpu-pass
 * `mesh-shapes.ts`) for one instanced draw per shape (`ranges`). Pure (no GPU): the mesh pass
 * (mesh-pass.ts) uploads `data[0 .. count * MESH_INSTANCE_FLOATS]`.
 *
 * Per instance (80 B, `MESH_INSTANCE_FLOATS` f32): the world matrix (column-major, 16 f32, from
 * `@render-riff/scene` `worldMatrices`), then the colour (linear rgb + 1). `mesh.color` is
 * sRGB-authored (a colour picker value) and linearised here for the linear HDR scene target.
 *
 * Rebuilt only when the scene mirror's `revision` changes (`syncMeshInstances`); the array is
 * reused and grows by doubling, so a frame without a scene change allocates nothing.
 * Animatable values: the mesh component has none yet (primitive + literal colour; the transform
 * is literal), so there is no param resolution here.
 */
import {
  MESH_SHAPE_IDS,
  MESH_SHAPES,
  meshShapeOf,
  srgbToLinear,
  type MeshShapeId,
  type MeshShapeRange,
} from '@render-riff/gpu-pass';
import { componentEnabled, findByPrimary, worldMatrices, type Scene } from '@render-riff/scene';

/** f32 per instance: mat4 (16) + colour rgba (4). */
export const MESH_INSTANCE_FLOATS = 20;
export const MESH_INSTANCE_BYTES = MESH_INSTANCE_FLOATS * 4;

/** What the instance packer reads: the mirror's layers and its change counter. */
export interface MeshSceneSource {
  scene: Scene;
  runtime: Scene;
  revision: number;
}

export type MeshInstances = {
  /** Packed instances (only the first `count` are valid). */
  data: Float32Array<ArrayBuffer>;
  count: number;
  /** The instances of each shape in use, in `MESH_SHAPE_IDS` order (contiguous from 0). */
  ranges: MeshShapeRange[];
  /** Revision the data was built from (-1: never built). */
  revision: number;
  /** Times the data was rebuilt (tests: no rebuild without a change). */
  rebuilds: number;
  /** Bumped on every rebuild (the GPU side compares it to re-upload). */
  version: number;
};

export function createMeshInstances(capacity = 16): MeshInstances {
  return {
    data: new Float32Array(Math.max(1, capacity) * MESH_INSTANCE_FLOATS),
    count: 0,
    ranges: [],
    revision: -1,
    rebuilds: 0,
    version: 0,
  };
}

type MeshLayer = {
  meshes: ReturnType<typeof findByPrimary<'mesh'>>;
  world: ReturnType<typeof worldMatrices>;
};

function layerOf(scene: Scene): MeshLayer | null {
  const meshes = findByPrimary(scene, 'mesh');
  return meshes.length === 0 ? null : { meshes, world: worldMatrices(scene) };
}

/**
 * One layer's instances of `shape`, packed at `at` (grows `m.data` when needed). Returns the next
 * index.
 */
function packLayer(m: MeshInstances, layer: MeshLayer, shape: MeshShapeId, at: number): number {
  const { meshes, world } = layer;
  let i = at;
  for (const { entity, data } of meshes) {
    if (meshShapeOf(data.kind) !== shape) continue;
    if (!componentEnabled(data)) continue; // V604: a Mesh switched off is not drawn
    const w = world.get(entity.id);
    if (!w) continue; // in a parent cycle (refused by validation; never drawn)
    ensureCapacity(m, i + 1);
    const o = i * MESH_INSTANCE_FLOATS;
    m.data.set(w, o);
    const c = data.color;
    m.data[o + 16] = srgbToLinear(clamp01(c[0]));
    m.data[o + 17] = srgbToLinear(clamp01(c[1]));
    m.data[o + 18] = srgbToLinear(clamp01(c[2]));
    m.data[o + 19] = 1;
    i++;
  }
  return i;
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

function ensureCapacity(m: MeshInstances, n: number): void {
  const need = n * MESH_INSTANCE_FLOATS;
  if (m.data.length >= need) return;
  let len = m.data.length;
  while (len < need) len *= 2;
  const next = new Float32Array(len);
  next.set(m.data);
  m.data = next;
}

/** Repack all instances from `src`: by shape, then both layers (authored first). */
export function packMeshInstances(m: MeshInstances, src: MeshSceneSource): void {
  const layers = [layerOf(src.scene), layerOf(src.runtime)];
  m.ranges = [];
  let n = 0;
  for (const shape of MESH_SHAPE_IDS) {
    const first = n;
    for (const layer of layers) if (layer) n = packLayer(m, layer, shape, n);
    if (n > first) m.ranges.push({ shape, first, count: n - first });
  }
  m.count = n;
  m.revision = src.revision;
  m.rebuilds++;
  m.version++;
}

/** Repack when the source changed since the last build. True = rebuilt. */
export function syncMeshInstances(m: MeshInstances, src: MeshSceneSource | null): boolean {
  if (!src) {
    if (m.count === 0 && m.revision === -2) return false;
    m.count = 0;
    m.ranges = [];
    m.revision = -2; // "no source": rebuilt once when one appears
    m.version++;
    return true;
  }
  if (src.revision === m.revision) return false;
  packMeshInstances(m, src);
  return true;
}

/** World AABB of the scene's mesh instances (their shapes' local boxes under the world matrices). */
export type MeshBounds = {
  min: [number, number, number];
  max: [number, number, number];
};

/**
 * T415: the union of every mesh instance's world box (both layers), null = no mesh. What the
 * shadow fit reads as the bounded casters (render-graph `shadow-fit.ts`): |M3x3| x the shape's
 * half extents around the translation (exact for the cube and the flat plane, the box for a sphere).
 */
export function meshInstanceBounds(m: MeshInstances): MeshBounds | null {
  if (m.count === 0) return null;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const d = m.data;
  for (const r of m.ranges) {
    const [hx, hy, hz] = MESH_SHAPES[r.shape].half;
    for (let i = r.first; i < r.first + r.count; i++) {
      const o = i * MESH_INSTANCE_FLOATS;
      for (let k = 0; k < 3; k++) {
        const e =
          hx * Math.abs(d[o + k]!) + hy * Math.abs(d[o + 4 + k]!) + hz * Math.abs(d[o + 8 + k]!);
        const c = d[o + 12 + k]!;
        if (!Number.isFinite(e) || !Number.isFinite(c)) continue;
        min[k] = Math.min(min[k]!, c - e);
        max[k] = Math.max(max[k]!, c + e);
      }
    }
  }
  return min.every(Number.isFinite) && max.every(Number.isFinite) ? { min, max } : null;
}
