import { localMatrix, multiply, type Mat4 } from './math';
import type { ActorDataMap, ComponentDataMap, Entity, JsonObject, Scene } from './types';

export interface SceneIndex {
  byId: Map<string, Entity>;
  /** Children per parent id, in scene order. */
  children: Map<string, Entity[]>;
  /** Entities whose parent is null or missing, in scene order. */
  roots: Entity[];
}

export function buildIndex(scene: Scene): SceneIndex {
  const byId = new Map<string, Entity>();
  for (const e of scene.entities) byId.set(e.id, e);
  const children = new Map<string, Entity[]>();
  const roots: Entity[] = [];
  for (const e of scene.entities) {
    if (e.parent !== null && byId.has(e.parent)) {
      const list = children.get(e.parent);
      if (list) list.push(e);
      else children.set(e.parent, [e]);
    } else roots.push(e);
  }
  return { byId, children, roots };
}

/** Parents before children (depth-first from the roots; entities in a parent cycle are omitted). */
export function traverse(index: SceneIndex): Entity[] {
  const out: Entity[] = [];
  const visit = (e: Entity): void => {
    out.push(e);
    for (const c of index.children.get(e.id) ?? []) visit(c);
  };
  for (const r of index.roots) visit(r);
  return out;
}

/** World matrix per entity id (column-major Float32Array). */
export function worldMatrices(
  scene: Scene,
  index: SceneIndex = buildIndex(scene),
): Map<string, Mat4> {
  const out = new Map<string, Mat4>();
  for (const e of traverse(index)) {
    const local = localMatrix(e.transform);
    const parent = e.parent === null ? undefined : out.get(e.parent);
    out.set(e.id, parent ? multiply(parent, local) : local);
  }
  return out;
}

/** A401: every entity whose actor is of `type`, with its data and sub-type, in scene order. */
export function findByActor<K extends string>(
  scene: Scene,
  type: K,
): {
  entity: Entity;
  data: K extends keyof ActorDataMap ? ActorDataMap[K] : JsonObject;
  sub: string | undefined;
}[] {
  type D = K extends keyof ActorDataMap ? ActorDataMap[K] : JsonObject;
  const out: { entity: Entity; data: D; sub: string | undefined }[] = [];
  for (const entity of scene.entities)
    if (entity.actor.type === type)
      out.push({ entity, data: entity.actor.data as unknown as D, sub: entity.actor.sub });
  return out;
}

/** The actor data of `e` when its actor is of `type`, else undefined. */
export function actorData<K extends keyof ActorDataMap>(
  e: Entity,
  type: K,
): ActorDataMap[K] | undefined {
  return e.actor.type === type ? (e.actor.data as unknown as ActorDataMap[K]) : undefined;
}

/** Every entity carrying component `type` (extra components, not actors), in scene order. */
export function findByComponent<K extends string>(
  scene: Scene,
  type: K,
): {
  entity: Entity;
  component: K extends keyof ComponentDataMap ? ComponentDataMap[K] : JsonObject;
}[] {
  type C = K extends keyof ComponentDataMap ? ComponentDataMap[K] : JsonObject;
  const out: { entity: Entity; component: C }[] = [];
  for (const entity of scene.entities) {
    const component = entity.components[type];
    if (component !== undefined) out.push({ entity, component: component as unknown as C });
  }
  return out;
}

/** Actor data / a component is on unless it carries `enabled: false` (SC02). */
export function componentEnabled(component: unknown): boolean {
  return (component as { enabled?: unknown } | null)?.enabled !== false;
}

/** T416: every SDF map file referenced by an `sdf` actor in these layers (enabled or not). */
export function sdfMapFiles(layers: readonly Scene[]): string[] {
  const files = new Set<string>();
  for (const s of layers) for (const { data } of findByActor(s, 'sdf')) files.add(data.map);
  return [...files];
}
