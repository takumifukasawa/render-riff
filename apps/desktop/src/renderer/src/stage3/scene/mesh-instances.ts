/**
 * Mesh instances of the rendered scene (SC02): every entity with a `mesh` component, in both
 * layers (authored scene + runtime), sorted by shape (M1a: `cube` / `sphere` / `plane`, gpu-pass
 * `mesh-shapes.ts`), then by the GLSL file of its material (M2b), for one instanced draw per shape
 * (`ranges`: shadow, wire, mask) or per shape and pipeline (`draws`). Pure (no GPU): the mesh pass
 * (mesh-pass.ts) uploads `data[0 .. count * MESH_INSTANCE_FLOATS]` and
 * `materials[0 .. count * MESH_MATERIAL_FLOATS]`.
 *
 * Per instance (80 B, `MESH_INSTANCE_FLOATS` f32): the world matrix (column-major, 16 f32, from
 * `@render-riff/scene` `worldMatrices`), then the colour (linear rgb + 1). `mesh.color` is
 * sRGB-authored (a colour picker value) and linearised here for the linear HDR scene target.
 * M1b: and one material record (112 B, `MESH_MATERIAL_FLOATS` f32: the shader's `MeshMaterial`) at
 * the same index: colour, emissive (linear), roughness / metallic, 16 floats for the params
 * its material's shader declares (M2b). The values are `resolveMeshMaterial`'s; an entity value that does not fit is not
 * used, and the Console says so once per entity, param and reason (again only after it fitted).
 *
 * M2F: while a mesh's new material is still being read or compiled the mesh keeps the look it had
 * (material-looks.ts). Its transform and shape follow the scene.
 *
 * Rebuilt only when the scene mirror's or the materials' `revision` changes (`syncMeshInstances`);
 * the array is reused and grows by doubling, so a frame without a scene change allocates nothing.
 * The mesh component has no `{ param }` values, so there is no param resolution here.
 */
import {
  MESH_SHAPE_IDS,
  MESH_SHAPES,
  meshShapeOf,
  type MeshShapeId,
  type MeshShapeRange,
} from '@render-riff/gpu-pass';
import {
  componentEnabled,
  findByPrimary,
  materialIdOf,
  resolveMeshMaterial,
  worldMatrices,
  type DroppedMeshParam,
  type Entity,
  type MeshData,
  type Scene,
} from '@render-riff/scene';
import type { MaterialTextureSet } from './material-textures';
import {
  BUILTIN_MATERIAL,
  type MeshMaterial,
  type MeshMaterialSource,
} from './mesh-material-source';
import { dropOldLooks, keptLook, type MaterialLooks } from './material-looks';
import {
  MESH_MATERIAL_BYTES,
  MESH_MATERIAL_FLOATS,
  packMaterialRecord,
  warnDroppedParams,
} from './material-record';

/** f32 per instance: mat4 (16) + colour rgba (4). */
export const MESH_INSTANCE_FLOATS = 20;
export const MESH_INSTANCE_BYTES = MESH_INSTANCE_FLOATS * 4;
export { MESH_MATERIAL_BYTES, MESH_MATERIAL_FLOATS };

/** What the instance packer reads: the mirror's layers and its change counter. */
export interface MeshSceneSource {
  scene: Scene;
  runtime: Scene;
  revision: number;
  /** The scene's name (the mirror's): another one starts with no kept looks. */
  name?: string | null;
}

/** The instances of one shape whose material has the GLSL file `shader` and the images `textures` (null = none). */
export type MeshDraw = MeshShapeRange & {
  shader: string | null;
  textures: MaterialTextureSet | null;
};

export type MeshInstances = {
  /** Packed instances (only the first `count` are valid). */
  data: Float32Array<ArrayBuffer>;
  /** Packed material records, same indices as `data`. */
  materials: Float32Array<ArrayBuffer>;
  count: number;
  /** The instances of each shape in use, in `MESH_SHAPE_IDS` order (contiguous from 0). */
  ranges: MeshShapeRange[];
  /** `ranges` split by the material's shader (no shader first, then by file name). */
  draws: MeshDraw[];
  /** Revision the data was built from (-1: never built). */
  revision: number;
  /** The materials' revision the data was built from. */
  materialRevision: number;
  /** Times the data was rebuilt (tests: no rebuild without a change). */
  rebuilds: number;
  /** Bumped on every rebuild (the GPU side compares it to re-upload). */
  version: number;
  /** The warnings about ignored values that hold now (`<entity>\n<param>\n<reason>`). */
  warned: Set<string>;
  /** What each mesh of the last build is drawn with, by entity id. */
  readonly looks: MaterialLooks<MeshData>;
  /** The scene `looks` are of. */
  looksOf: string | null;
  readonly log: Pick<Console, 'warn'>;
};

export function createMeshInstances(
  capacity = 16,
  log: Pick<Console, 'warn'> = console,
): MeshInstances {
  return {
    data: new Float32Array(Math.max(1, capacity) * MESH_INSTANCE_FLOATS),
    materials: new Float32Array(Math.max(1, capacity) * MESH_MATERIAL_FLOATS),
    count: 0,
    ranges: [],
    draws: [],
    revision: -1,
    materialRevision: 0,
    rebuilds: 0,
    version: 0,
    warned: new Set(),
    looks: new Map(),
    looksOf: null,
    log,
  };
}

type MeshItem = {
  entity: Entity;
  /** Whose `color` and `params` count (the shape is the scene's). */
  data: MeshData;
  world: ArrayLike<number>;
  shape: number;
  material: MeshMaterial;
};

/** The meshes of one layer that are drawn, in entity order. */
function collectLayer(
  m: MeshInstances,
  scene: Scene,
  materials: MeshMaterialSource | undefined,
  out: MeshItem[],
): void {
  const meshes = findByPrimary(scene, 'mesh');
  if (meshes.length === 0) return;
  const world = worldMatrices(scene);
  for (const { entity, data } of meshes) {
    if (!componentEnabled(data)) continue; // V604: a Mesh switched off is not drawn
    const w = world.get(entity.id);
    if (!w) continue; // in a parent cycle (refused by validation; never drawn)
    const id = materialIdOf('mesh', data);
    const kept = materials ? keptLook(m.looks, m.rebuilds, entity.id, id, data, materials) : null;
    out.push({
      entity,
      data: kept?.data ?? data,
      world: w,
      shape: MESH_SHAPE_IDS.indexOf(meshShapeOf(data.kind)),
      material: materials ? materials.of(kept?.material ?? id) : BUILTIN_MATERIAL,
    });
  }
}

/** Shape, then shader, then images ('' = none, first); the sort is stable, so entity order stays inside. */
function byDraw(a: MeshItem, b: MeshItem): number {
  if (a.shape !== b.shape) return a.shape - b.shape;
  const x = a.material.shader ?? '';
  const y = b.material.shader ?? '';
  if (x !== y) return x < y ? -1 : 1;
  const s = imagesOf(a.material);
  const t = imagesOf(b.material);
  return s < t ? -1 : s > t ? 1 : 0;
}
const imagesOf = (m: MeshMaterial): string => m.textures?.key ?? '';

function packItem(m: MeshInstances, item: MeshItem, i: number, warned: Set<string>): void {
  const { entity, data, material } = item;
  const o = i * MESH_INSTANCE_FLOATS;
  const mo = i * MESH_MATERIAL_FLOATS;
  m.data.set(item.world, o);
  dropped.length = 0;
  const v = resolveMeshMaterial(data, material.values, dropped, material.declaration);
  packMaterialRecord(m.materials, mo, v, material.declaration, material.textures?.mask);
  // the vertex colour (`vColor`) = the record's colour
  for (let k = 0; k < 4; k++) m.data[o + 16 + k] = m.materials[mo + k]!;
  warnDroppedParams('mesh', entity.id, dropped, m.warned, warned, m.log);
}

/** The entity values the last `resolveMeshMaterial` skipped (reused: packing allocates no list). */
const dropped: DroppedMeshParam[] = [];

function ensureCapacity(m: MeshInstances, n: number): void {
  m.data = grown(m.data, n * MESH_INSTANCE_FLOATS);
  m.materials = grown(m.materials, n * MESH_MATERIAL_FLOATS);
}

function grown(a: Float32Array<ArrayBuffer>, need: number): Float32Array<ArrayBuffer> {
  if (a.length >= need) return a;
  let len = a.length;
  while (len < need) len *= 2;
  const next = new Float32Array(len);
  next.set(a);
  return next;
}

/** Repack all instances from `src`: by shape, then shader, then both layers (authored first). */
export function packMeshInstances(
  m: MeshInstances,
  src: MeshSceneSource,
  materials?: MeshMaterialSource,
): void {
  const items: MeshItem[] = [];
  collectLayer(m, src.scene, materials, items);
  collectLayer(m, src.runtime, materials, items);
  dropOldLooks(m.looks, m.rebuilds);
  items.sort(byDraw);
  ensureCapacity(m, items.length);
  const warned = new Set<string>();
  m.ranges = [];
  m.draws = [];
  let range: MeshShapeRange | undefined;
  let draw: MeshDraw | undefined;
  items.forEach((item, i) => {
    packItem(m, item, i, warned);
    const shape: MeshShapeId = MESH_SHAPE_IDS[item.shape]!;
    const { shader, textures = null } = item.material;
    if (range?.shape !== shape) {
      m.ranges.push((range = { shape, first: i, count: 0 }));
      draw = undefined;
    }
    if (!draw || draw.shader !== shader || draw.textures?.key !== textures?.key)
      m.draws.push((draw = { shape, first: i, count: 0, shader, textures }));
    range.count++;
    draw.count++;
  });
  m.count = items.length;
  m.warned = warned;
  m.revision = src.revision;
  m.materialRevision = materials?.revision() ?? 0;
  m.rebuilds++;
  m.version++;
}

/** Repack when the source or the materials changed since the last build. True = rebuilt. */
export function syncMeshInstances(
  m: MeshInstances,
  src: MeshSceneSource | null,
  materials?: MeshMaterialSource,
): boolean {
  if (!src) {
    if (m.count === 0 && m.revision === -2) return false;
    m.count = 0;
    m.ranges = [];
    m.draws = [];
    m.looks.clear();
    m.revision = -2; // "no source": rebuilt once when one appears
    m.version++;
    return true;
  }
  if (src.revision === m.revision && (materials?.revision() ?? 0) === m.materialRevision)
    return false;
  // F4R: a new scene does not show the old scene's look, also where an entity id is in both
  if (m.looksOf !== (src.name ?? null)) {
    m.looks.clear();
    m.looksOf = src.name ?? null;
  }
  packMeshInstances(m, src, materials);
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
