/**
 * EDITOR window, pure (SC03): what the Hierarchy panel shows and the ops its edits make. The tree
 * (parent / sibling order = order in `scene.entities`), unique names ("Cube", "Cube 1", ...), new
 * ids, a new cube, a duplicated subtree (fresh ids, parents remapped) and the reparent op of a drop
 * (cycles refused). No DOM, no store: `scene-edits.ts` applies these through the scene store.
 */
import {
  buildIndex,
  DEFAULT_ENTITY_IDS,
  DEFAULT_SDF_MAP_FILE,
  defaultScene,
  subtreeIds,
  type Entity,
  type Scene,
  type SceneLayer,
  type SceneOp,
} from '@render-riff/scene';

export type TreeRow = {
  id: string;
  name: string;
  /** 0 = a root. */
  depth: number;
  parent: string | null;
  layer: SceneLayer;
  hasChildren: boolean;
  /** Children shown (always false without children). */
  expanded: boolean;
};

function layerRows(
  scene: Scene,
  layer: SceneLayer,
  collapsed: ReadonlySet<string>,
  out: TreeRow[],
): void {
  const index = buildIndex(scene);
  const seen = new Set<string>();
  const visit = (e: Entity, depth: number): void => {
    if (seen.has(e.id)) return; // a cycle (validation refuses one; belt and braces)
    seen.add(e.id);
    const kids = index.children.get(e.id) ?? [];
    const expanded = kids.length > 0 && !collapsed.has(e.id);
    out.push({
      id: e.id,
      name: e.name,
      depth,
      parent: e.parent,
      layer,
      hasChildren: kids.length > 0,
      expanded,
    });
    if (expanded) for (const c of kids) visit(c, depth + 1);
  };
  for (const r of index.roots) visit(r, 0);
}

/**
 * The visible rows: the authored scene, then the runtime layer (greyed, read-only in the panel),
 * depth first in sibling order; children of a collapsed entity are left out.
 */
export function treeRows(
  scene: Scene,
  runtime: Scene,
  collapsed: ReadonlySet<string> = new Set(),
): TreeRow[] {
  const out: TreeRow[] = [];
  layerRows(scene, 'scene', collapsed, out);
  layerRows(runtime, 'runtime', collapsed, out);
  return out;
}

/** `"Cube 3"` -> `"Cube"`; a name without a number suffix is its own base. */
export function nameBase(name: string): string {
  const m = /^(.*\S) \d+$/.exec(name);
  return m ? m[1]! : name;
}

/** `base` if no entity has it, else `"base 1"`, `"base 2"`, ... (the first free one). */
export function uniqueName(base: string, taken: Iterable<string>): string {
  const names = new Set(taken);
  if (!names.has(base)) return base;
  for (let i = 1; ; i++) {
    const n = `${base} ${i}`;
    if (!names.has(n)) return n;
  }
}

const RESERVED_IDS: ReadonlySet<string> = new Set(Object.values(DEFAULT_ENTITY_IDS));

/**
 * The default scene's ids (`particles`, `grid`, `capture-source`, SC02) stay reserved even after
 * the entity is deleted, so a new entity never takes the place of a system entity (SC05).
 */
export const isReservedEntityId = (id: string): boolean => RESERVED_IDS.has(id);

/**
 * A fresh entity id (`e-` + 10 base-36 chars) that `taken` does not hold and that is not a
 * reserved default id (the `e-` prefix already rules those out; the check keeps it so if either
 * changes).
 */
export function newEntityId(taken: (id: string) => boolean, random: () => number = Math.random) {
  for (;;) {
    let s = 'e-';
    for (let i = 0; i < 10; i++) s += Math.floor(random() * 36).toString(36);
    if (!taken(s) && !isReservedEntityId(s)) return s;
  }
}

/** Default colour of a new cube (linear RGB, light grey). */
export const DEFAULT_CUBE_COLOR: [number, number, number] = [0.8, 0.8, 0.8];

/** A unit cube at the origin (identity rotation, scale 1) with the default colour. */
export function cubeEntity(id: string, name: string, parent: string | null): Entity {
  return {
    id,
    name,
    parent,
    transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
    components: { mesh: { primitive: 'cube', color: [...DEFAULT_CUBE_COLOR] } },
  };
}

/** T416: a new SDF object's colour (sRGB-authored) and proxy half extents. */
export const DEFAULT_SDF_COLOR: [number, number, number] = [0.85, 0.55, 0.3];
export const DEFAULT_SDF_SIZE: [number, number, number] = [0.5, 0.5, 0.5];

/** T416: a new SDF object (the default sphere map file, `sketches/sdf/sphere.glsl`). */
export function sdfEntity(id: string, name: string, parent: string | null): Entity {
  return {
    id,
    name,
    parent,
    transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
    components: {
      sdf: {
        map: DEFAULT_SDF_MAP_FILE,
        size: [...DEFAULT_SDF_SIZE],
        color: [...DEFAULT_SDF_COLOR],
      },
    },
  };
}

/**
 * R412: what the Hierarchy's Add menu makes (in menu order). The defaults' kinds (lights, grid,
 * particles, capture source) let a deleted default entity be brought back from the UI.
 */
export type AddKind =
  'cube' | 'sdf' | 'directionalLight' | 'pointLight' | 'grid' | 'particles' | 'captureSource';

/** `slug`: the menu item's test id suffix (`hierarchy-add-<slug>`). */
export const ADD_KINDS: readonly { kind: AddKind; label: string; slug: string }[] = [
  { kind: 'cube', label: 'Cube', slug: 'cube' },
  { kind: 'sdf', label: 'SDF Object', slug: 'sdf' },
  { kind: 'directionalLight', label: 'Directional Light', slug: 'directional-light' },
  { kind: 'pointLight', label: 'Point Light', slug: 'point-light' },
  { kind: 'grid', label: 'Grid', slug: 'grid' },
  { kind: 'particles', label: 'Particles', slug: 'particles' },
  { kind: 'captureSource', label: 'Capture Source', slug: 'capture-source' },
];

export const isAddKind = (x: unknown): x is AddKind => ADD_KINDS.some((k) => k.kind === x);

/** The default scene's entity a kind recreates (`defaults.ts`), if any. */
const DEFAULT_ID_OF: Partial<Record<AddKind, string>> = {
  directionalLight: DEFAULT_ENTITY_IDS.sun,
  grid: DEFAULT_ENTITY_IDS.grid,
  particles: DEFAULT_ENTITY_IDS.particles,
  captureSource: DEFAULT_ENTITY_IDS.captureSource,
};

/**
 * The reserved default id a new entity of `kind` takes back when it is free (the default was
 * deleted): the entity then IS the default again. Null for kinds without a default.
 */
export const defaultIdOf = (kind: AddKind): string | null => DEFAULT_ID_OF[kind] ?? null;

/** The base name of a new entity of `kind` ("Cube", "Directional Light", ...). */
export const baseNameOf = (kind: AddKind): string =>
  ADD_KINDS.find((k) => k.kind === kind)?.label ?? kind;

/** R412: a new point light's irradiance scale (inverse square: about 1.25 at 2 m) and height. */
export const DEFAULT_POINT_LIGHT_INTENSITY = 5;
export const DEFAULT_POINT_LIGHT_POSITION: [number, number, number] = [0, 2, 0];

/** A new entity of `kind`: the defaults' kinds copy the default entity (components, transform). */
export function entityOfKind(
  kind: AddKind,
  id: string,
  name: string,
  parent: string | null,
): Entity {
  if (kind === 'cube') return cubeEntity(id, name, parent);
  if (kind === 'sdf') return sdfEntity(id, name, parent);
  if (kind === 'pointLight')
    return {
      id,
      name,
      parent,
      transform: { t: [...DEFAULT_POINT_LIGHT_POSITION], r: [0, 0, 0, 1], s: [1, 1, 1] },
      components: {
        light: { kind: 'point', color: [1, 1, 1], intensity: DEFAULT_POINT_LIGHT_INTENSITY },
      },
    };
  const d = defaultScene().entities.find((e) => e.id === DEFAULT_ID_OF[kind]);
  if (!d) throw new Error(`no default entity for ${kind}`);
  return { ...d, id, name, parent };
}

/**
 * The `add` op that duplicates `id` with its subtree: every entity gets a fresh id (`newId`),
 * parents inside the copy are remapped, the copy's root keeps the original's parent and is named
 * uniquely among its siblings ("Cube" -> "Cube 1"). The copy is inserted right after the original
 * in the entity list, so it is the original's next sibling. Returns the op and the copy's root id.
 */
export function duplicateOp(
  scene: Scene,
  id: string,
  newId: (taken: (id: string) => boolean) => string,
): { op: Extract<SceneOp, { op: 'add' }>; root: string } | null {
  const from = scene.entities.findIndex((e) => e.id === id);
  if (from < 0) return null;
  const inside = subtreeIds(scene, id);
  const used = new Set(scene.entities.map((e) => e.id));
  const map = new Map<string, string>();
  for (const e of scene.entities)
    if (inside.has(e.id)) {
      const n = newId((x) => used.has(x));
      used.add(n);
      map.set(e.id, n);
    }
  const original = scene.entities[from]!;
  const siblingNames = scene.entities
    .filter((e) => e.parent === original.parent)
    .map((e) => e.name);
  const copies: Entity[] = [];
  // the root first, then the rest in list order (their sibling order is kept)
  for (const e of [original, ...scene.entities.filter((x) => inside.has(x.id) && x.id !== id)]) {
    const c = structuredClone(e);
    c.id = map.get(e.id)!;
    c.parent = e.id === id ? e.parent : map.get(e.parent!)!;
    if (e.id === id) c.name = uniqueName(nameBase(e.name), siblingNames);
    copies.push(c);
  }
  const at = copies.map((_, i) => from + 1 + i);
  return { op: { op: 'add', entities: copies, at }, root: map.get(id)! };
}

/** Where a dragged entity goes: under `parent` (null = root), before sibling `before` (null = last). */
export type DropTarget = { parent: string | null; before: string | null };

export type MoveResult =
  | { ok: true; op: Extract<SceneOp, { op: 'reparent' }> }
  | { ok: false; reason: 'unchanged' | 'cycle' | 'unknown' };

/**
 * The reparent op that moves `id` to `target`, or why not: into itself or its own subtree is a
 * cycle, an unknown id / parent / sibling is refused, a move that changes nothing is `unchanged`.
 * `index` = the final list index (packages/scene reparent): before `before` among the remaining
 * entities, else after the parent's last remaining child (else where it is).
 */
export function moveOp(scene: Scene, id: string, target: DropTarget): MoveResult {
  const from = scene.entities.findIndex((e) => e.id === id);
  if (from < 0) return { ok: false, reason: 'unknown' };
  const entity = scene.entities[from]!;
  if (target.parent !== null) {
    if (!scene.entities.some((e) => e.id === target.parent))
      return { ok: false, reason: 'unknown' };
    if (subtreeIds(scene, id).has(target.parent)) return { ok: false, reason: 'cycle' };
  }
  if (target.before === id) return { ok: false, reason: 'unchanged' };
  const rest = scene.entities.filter((e) => e.id !== id);
  let index: number;
  if (target.before !== null) {
    const b = rest.findIndex((e) => e.id === target.before);
    if (b < 0 || rest[b]!.parent !== target.parent) return { ok: false, reason: 'unknown' };
    index = b;
  } else {
    let last = -1;
    rest.forEach((e, i) => {
      if (e.parent === target.parent) last = i;
    });
    index = last >= 0 ? last + 1 : from;
  }
  if (entity.parent === target.parent && index === from) return { ok: false, reason: 'unchanged' };
  return { ok: true, op: { op: 'reparent', id, parent: target.parent, index } };
}

/** The ids of `ids` that are not inside another one's subtree (a delete / duplicate of both = one). */
export function topLevelIds(scene: Scene, ids: readonly string[]): string[] {
  const set = new Set(ids.filter((id) => scene.entities.some((e) => e.id === id)));
  const parentOf = new Map(scene.entities.map((e) => [e.id, e.parent] as const));
  return [...set].filter((id) => {
    for (let p = parentOf.get(id) ?? null; p !== null; p = parentOf.get(p) ?? null)
      if (set.has(p)) return false;
    return true;
  });
}

export type TreeNavigation = { select?: string; expand?: string; collapse?: string };

/**
 * Arrow-key navigation over the visible rows (Unity / file-tree style): Up / Down = previous /
 * next row (Home / End = first / last); Right = expand a collapsed row, else go to its first
 * child; Left = collapse an expanded row, else go to its parent. Nothing selected: Down / Up pick
 * the first / last row.
 */
export function navigateTree(
  rows: readonly TreeRow[],
  current: string | null,
  key: string,
): TreeNavigation | null {
  if (rows.length === 0) return null;
  const i = current === null ? -1 : rows.findIndex((r) => r.id === current);
  if (key === 'Home') return { select: rows[0]!.id };
  if (key === 'End') return { select: rows[rows.length - 1]!.id };
  if (i < 0) {
    if (key === 'ArrowDown') return { select: rows[0]!.id };
    if (key === 'ArrowUp') return { select: rows[rows.length - 1]!.id };
    return null;
  }
  const row = rows[i]!;
  switch (key) {
    case 'ArrowDown':
      return i + 1 < rows.length ? { select: rows[i + 1]!.id } : null;
    case 'ArrowUp':
      return i > 0 ? { select: rows[i - 1]!.id } : null;
    case 'ArrowRight':
      if (!row.hasChildren) return null;
      if (!row.expanded) return { expand: row.id };
      return { select: rows[i + 1]!.id };
    case 'ArrowLeft': {
      if (row.expanded) return { collapse: row.id };
      const parent = rows.find((r) => r.id === row.parent && r.layer === row.layer);
      return parent ? { select: parent.id } : null;
    }
    default:
      return null;
  }
}
