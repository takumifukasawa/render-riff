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
 * M2F: while a mesh's new material is still being read or compiled (`waiting`) the mesh keeps the
 * look it had: the material it was drawn with and the values the entity stored then, never the new
 * ones in the old shader's record. Its transform and shape follow the scene. A mesh without a look
 * yet is drawn with what the new material answers meanwhile (the built-in look).
 *
 * Rebuilt only when the scene mirror's or the materials' `revision` changes (`syncMeshInstances`);
 * the array is reused and grows by doubling, so a frame without a scene change allocates nothing.
 * The mesh component has no `{ param }` values, so there is no param resolution here.
 */
import {
  MESH_SHAPE_IDS,
  MESH_SHAPES,
  meshShapeOf,
  srgbToLinear,
  type MeshShapeId,
  type MeshShapeRange,
} from '@render-riff/gpu-pass';
import {
  componentEnabled,
  findByPrimary,
  meshMaterialId,
  packMaterialParams,
  resolveMeshMaterial,
  worldMatrices,
  type DroppedMeshParam,
  type Entity,
  type MeshData,
  type MeshMaterialValues,
  type Scene,
} from '@render-riff/scene';
import { writeTextureFields, type MaterialTextureSet } from './material-textures';
import {
  BUILTIN_MATERIAL,
  type MeshMaterial,
  type MeshMaterialSource,
} from './mesh-material-source';

/** f32 per instance: mat4 (16) + colour rgba (4). */
export const MESH_INSTANCE_FLOATS = 20;
export const MESH_INSTANCE_BYTES = MESH_INSTANCE_FLOATS * 4;
/**
 * f32 per material record: colour (4), emissive x its intensity (4), roughness / metallic / uvScale (4), user (16).
 * The layout of `MeshMaterial` in mesh-pass.ts and crates/shader-compiler `material.rs`.
 */
export const MESH_MATERIAL_FLOATS = 28;
export const MESH_MATERIAL_BYTES = MESH_MATERIAL_FLOATS * 4;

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
  readonly looks: Map<string, MeshLook>;
  /** The scene `looks` are of. */
  looksOf: string | null;
  readonly log: Pick<Console, 'warn'>;
};

/** Changed in place: a build allocates one for a new mesh only. */
type MeshLook = {
  /** The last material that was there (not `waiting`), and the mesh data it was drawn with. */
  material: string;
  data: MeshData;
  /** The build that saw the mesh last. */
  build: number;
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

/** The look mesh `id` keeps because its new material is on its way, else null (`data` is its look). */
function keptLook(
  m: MeshInstances,
  id: string,
  data: MeshData,
  materials: MeshMaterialSource,
): MeshLook | null {
  const material = meshMaterialId(data);
  const look = m.looks.get(id);
  if (look) look.build = m.rebuilds;
  if (materials.waiting(material)) return look && look.material !== material ? look : null;
  if (look) {
    look.material = material;
    look.data = data;
  } else m.looks.set(id, { material, data, build: m.rebuilds });
  return null;
}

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
    const kept = materials ? keptLook(m, entity.id, data, materials) : null;
    out.push({
      entity,
      data: kept?.data ?? data,
      world: w,
      shape: MESH_SHAPE_IDS.indexOf(meshShapeOf(data.kind)),
      material: materials ? materials.of(kept?.material ?? meshMaterialId(data)) : BUILTIN_MATERIAL,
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
  writeMaterial(m.materials, mo, v);
  writeTextureFields(m.materials, mo, v.uvScale, material.textures ?? null);
  packMaterialParams(material.declaration ?? null, v.user, m.materials, mo + USER_OFFSET);
  // the vertex colour (`vColor`) = the record's colour
  for (let k = 0; k < 4; k++) m.data[o + 16 + k] = m.materials[mo + k]!;
  if (dropped.length > 0) warnDropped(m, entity.id, warned);
}

/** The entity values the last `resolveMeshMaterial` skipped (reused: packing allocates no list). */
const dropped: DroppedMeshParam[] = [];

function warnDropped(m: MeshInstances, entity: string, warned: Set<string>): void {
  for (const d of dropped) {
    const key = `${entity}\n${d.id}\n${d.reason}`;
    if (!m.warned.has(key) && !warned.has(key))
      m.log.warn(
        `[mesh] entity ${entity}: the value ${d.id} = ${JSON.stringify(d.value)} is ignored: ${d.reason}`,
      );
    warned.add(key);
  }
}

function writeMaterial(out: Float32Array, o: number, v: MeshMaterialValues): void {
  out[o] = srgbToLinear(clamp01(v.color[0]));
  out[o + 1] = srgbToLinear(clamp01(v.color[1]));
  out[o + 2] = srgbToLinear(clamp01(v.color[2]));
  out[o + 3] = 1;
  for (let k = 0; k < 3; k++) out[o + 4 + k] = v.emissive[k]! * v.emissiveIntensity;
  out[o + 8] = v.roughness;
  out[o + 9] = v.metallic;
  // emissive.w and rm.zw: `writeTextureFields`; the user floats: `packMaterialParams`
}

/** The user floats inside a record (after colour, emissive, rm). */
const USER_OFFSET = 12;

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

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
  for (const [id, look] of m.looks) if (look.build !== m.rebuilds) m.looks.delete(id);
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
