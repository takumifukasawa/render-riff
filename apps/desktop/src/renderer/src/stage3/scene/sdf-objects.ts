/**
 * SDF objects of the rendered scene (T416): every `sdf` actor (A401; not
 * `enabled: false`) in both layers (authored, then runtime), as the render-graph SDF pass's
 * inputs (`SdfObjectInput`: map file, world matrix, proxy half extents, the material record). Pure
 * (no GPU). `files` = the distinct map files referenced (what the engine side compiles,
 * host/sdf-maps.ts).
 *
 * M4S: the record is that of a mesh (material-record.ts). An object without `material` has none
 * (never `default`): the built-in values in its own colour. `shader` = the GLSL file of its
 * material: the pass draws it with the pipeline of (map, shader) once there is one. While a new
 * material is still being read or compiled the object keeps its look (material-looks.ts).
 * M4X: `images` = those of its material, once a pipeline that reads them draws it; until then it has
 * the look without them.
 * Rebuilt only when the revision of the scene, the materials or the pairs changes.
 */
import type { SdfObjectInput } from '@render-riff/render-graph/standard';
import {
  componentEnabled,
  findByPrimary,
  materialAnswerOf,
  materialIdOf,
  resolveMeshMaterial,
  worldMatrices,
  type DroppedMeshParam,
  type Scene,
  type SdfData,
} from '@render-riff/scene';
import { dropOldLooks, keptLook, type MaterialLooks } from './material-looks';
import { MESH_MATERIAL_FLOATS, packMaterialRecord, warnDroppedParams } from './material-record';
import { drawsTextures } from './material-textures';
import type { MeshSceneSource } from './mesh-instances';
import type { MeshMaterial, MeshMaterialSource } from './mesh-material-source';
import type { SdfPairSource } from './sdf-pair-source';

export type SdfObjects = {
  list: SdfObjectInput[];
  /** Distinct map files referenced by drawn objects, in first-use order. */
  files: string[];
  /** Mirror revision the list was built from (-1 never, -2 "no source"). */
  revision: number;
  /** The revisions of the materials and the pairs it was built from. */
  materialRevision: number;
  pairRevision: number;
  rebuilds: number;
  /** The warnings about ignored values that hold now. */
  warned: Set<string>;
  readonly looks: MaterialLooks<SdfData>;
  /** The scene `looks` are of. */
  looksOf: string | null;
  readonly log: Pick<Console, 'warn'>;
};

export function createSdfObjects(log: Pick<Console, 'warn'> = console): SdfObjects {
  return {
    list: [],
    files: [],
    revision: -1,
    materialRevision: 0,
    pairRevision: 0,
    rebuilds: 0,
    warned: new Set(),
    looks: new Map(),
    looksOf: null,
    log,
  };
}

/** Who answers for the materials (absent: the built-in values only). */
export type SdfMaterials = {
  materials?: MeshMaterialSource | undefined;
  pairs?: SdfPairSource | undefined;
};

function packObject(
  o: SdfObjects,
  id: string,
  data: SdfData,
  world: SdfObjectInput['model'],
  m: SdfMaterials,
  warned: Set<string>,
): SdfObjectInput {
  const kept =
    m.materials && keptLook(o.looks, o.rebuilds, id, materialIdOf('sdf', data), data, m.materials);
  const look = kept?.data ?? data;
  const answer = materialAnswerOf<MeshMaterial>({ type: 'sdf', data: look }, m.materials?.of);
  const dropped: DroppedMeshParam[] = [];
  const v = resolveMeshMaterial(look, answer?.values, dropped, answer ? answer.declaration : null);
  warnDroppedParams('sdf', id, dropped, o.warned, warned, o.log);
  const shader = (answer && 'shader' in answer ? answer.shader : null) ?? null;
  const images = (answer && 'textures' in answer ? answer.textures : null) ?? null;
  const own = shader === null && !drawsTextures(images);
  const live = own ? null : (m.pairs?.live(data.map, shader) ?? null);
  const drawn = live?.textured ? images : null;
  const material = new Float32Array(MESH_MATERIAL_FLOATS);
  packMaterialRecord(material, 0, v, live ? live.declaration : answer?.declaration, drawn?.mask);
  return {
    map: data.map,
    shader,
    model: world,
    halfSize: [data.size[0], data.size[1], data.size[2]],
    color: [material[0]!, material[1]!, material[2]!],
    material,
    images: drawn,
  };
}

function packLayer(o: SdfObjects, scene: Scene, m: SdfMaterials, warned: Set<string>): void {
  const found = findByPrimary(scene, 'sdf');
  if (found.length === 0) return;
  const world = worldMatrices(scene);
  for (const { entity, data } of found) {
    if (!componentEnabled(data)) continue;
    const w = world.get(entity.id);
    if (!w) continue; // parent cycle (refused by validation)
    o.list.push(packObject(o, entity.id, data, w, m, warned));
  }
}

/** Rebuild from `src` when something it shows changed. True = rebuilt. */
export function syncSdfObjects(
  o: SdfObjects,
  src: MeshSceneSource | null,
  m: SdfMaterials = {},
): boolean {
  if (!src) {
    if (o.revision === -2) return false;
    o.list = [];
    o.files = [];
    o.looks.clear();
    o.revision = -2;
    o.rebuilds++;
    return true;
  }
  const materialRevision = m.materials?.revision() ?? 0;
  const pairRevision = m.pairs?.revision() ?? 0;
  if (
    src.revision === o.revision &&
    materialRevision === o.materialRevision &&
    pairRevision === o.pairRevision
  )
    return false;
  if (o.looksOf !== (src.name ?? null)) {
    o.looks.clear();
    o.looksOf = src.name ?? null;
  }
  const warned = new Set<string>();
  o.list = [];
  packLayer(o, src.scene, m, warned);
  packLayer(o, src.runtime, m, warned);
  dropOldLooks(o.looks, o.rebuilds);
  o.files = [...new Set(o.list.map((x) => x.map))];
  o.warned = warned;
  o.revision = src.revision;
  o.materialRevision = materialRevision;
  o.pairRevision = pairRevision;
  o.rebuilds++;
  return true;
}
