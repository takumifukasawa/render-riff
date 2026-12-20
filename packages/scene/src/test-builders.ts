/**
 * V603 (decision 0024): test-only builders and readers for scene entities. NOT exported from
 * `index.ts`; tests import `@render-riff/scene/src/test-builders` (desktop tests, e2e specs).
 *
 * Tests never write the primary component shape or the stored rotation by hand: they
 * build entities with `testEntity`, address role data with `rolePathOf`, read it with
 * `roleDataOf` / `roleTypeOf` / `roleSubOf`, and write rotation literals with `rot`. The scene
 * v6 / v7 switches then change this file instead of every test. Tests ABOUT the old shape
 * (migration fixtures, validation of the `actor` field, file key order) keep their literals.
 */
import './core'; // the app-wide registry's core types (role reads default to it)
import { componentIdFor } from './components';
import { primaryData, primaryDataPath, roleOf } from './role';
import { registerComponentType, sceneRegistry } from './registry';
import { rotationFromQuat, rotationQuat } from './math';
import type { ComponentItem, Entity, JsonObject, Quat, Scene, Transform, Vec3 } from './types';

/**
 * V6R01: registers plain (non-primary, unvalidated) component types on the app-wide registry, for
 * tests that write a component's data through the authored-shape check (a Missing type's data is
 * never written). Idempotent; each vitest file has its own registry.
 */
export function registerTestComponentTypes(...ids: string[]): void {
  for (const id of ids) {
    if (sceneRegistry.components.has(id)) continue;
    registerComponentType(sceneRegistry, {
      id,
      label: id,
      owner: 'test',
      addable: false,
      defaultData: () => ({}),
    });
  }
}

/** An entity's role (type, optional kind, data) as one value, for helpers that take it. */
export type RoleSpec = { readonly type: string; readonly sub?: string; readonly data: JsonObject };

/** Build a `RoleSpec` (`type` 'empty' = no role). */
export function roleSpec(type: string, sub?: string, data: JsonObject = {}): RoleSpec {
  return sub === undefined ? { type, data } : { type, sub, data };
}

/** The stored rotation for Euler degrees (YXZ: pitch x, yaw y, roll z); v7 stores them as given. */
export function rot(x = 0, y = 0, z = 0): Transform['r'] {
  return [x, y, z];
}

/** The stored rotation for a quaternion (exact values; for results and legacy numbers). */
export function rotQuat(x: number, y: number, z: number, w: number): Transform['r'] {
  return rotationFromQuat([x, y, z, w]);
}

/** The rotation stored in `tr`, as a quaternion. */
export function quatOf(tr: Transform): Quat {
  return rotationQuat(tr);
}

export type TestEntityInit = {
  id: string;
  /** Default: the id. */
  name?: string;
  /** Default: null (a root). */
  parent?: string | null;
  /** Default: identity at the origin. A partial replaces only the given parts. */
  transform?: Partial<Transform>;
  /** The primary type (`'empty'` or absent: no role) or a `RoleSpec`. */
  role?: string | RoleSpec;
  /** The kind of the role (light `point`). */
  sub?: string;
  /** The role's data (default `{}`). */
  data?: JsonObject;
  components?: ComponentItem[];
  source?: string;
};

/**
 * V604: the components of `spec` put in front of `rest`: the primary component (id `c-<type>`,
 * made free among `rest`; `sub` stored as `data.kind`), none for an Empty.
 */
function roleComponents(spec: RoleSpec, rest: readonly ComponentItem[]): ComponentItem[] {
  if (spec.type === 'empty') return [...rest];
  const data = spec.sub === undefined ? spec.data : { kind: spec.sub, ...spec.data };
  const id = componentIdFor(spec.type, (x) => rest.some((c) => c.id === x));
  return [{ id, type: spec.type, data }, ...rest];
}

/** An entity with sensible defaults; only what a test cares about is spelled out. */
export function testEntity(init: TestEntityInit): Entity {
  const spec: RoleSpec =
    typeof init.role === 'object'
      ? init.role
      : roleSpec(init.role ?? 'empty', init.sub, init.data ?? {});
  const tr = init.transform ?? {};
  const e: Entity = {
    id: init.id,
    name: init.name ?? init.id,
    parent: init.parent ?? null,
    transform: {
      t: tr.t ?? ([0, 0, 0] as Vec3),
      r: tr.r ?? rot(),
      s: tr.s ?? ([1, 1, 1] as Vec3),
    },
    components: roleComponents(spec, init.components ?? []),
  };
  if (init.source !== undefined) e.source = init.source;
  return e;
}

/** An op / override path into role data (`['components', <primary id>, 'data', key, ...]`). */
export type RolePath = ['components', string, 'data', string, ...string[]];

/** The op / override path to `keys` inside the role data of `target` (an entity or its primary type). */
export function rolePathOf(target: Entity | string, first: string, ...rest: string[]): RolePath;
export function rolePathOf(
  target: Entity | string,
  ...keys: (string | number)[]
): (string | number)[];
export function rolePathOf(
  target: Entity | string,
  ...keys: (string | number)[]
): (string | number)[] {
  const base =
    typeof target === 'string'
      ? ['components', componentIdFor(target, () => false), 'data']
      : primaryDataPath(target);
  return [...base, ...keys];
}

/**
 * V604: the override field (`components.<primary id>.data.<keys>`) of the role data of `target`
 * (an entity, or a type id: its builder id `c-<type>`); with no keys, the prefix field (trailing dot).
 */
export function roleFieldOf(target: Entity | string, ...keys: string[]): string {
  const [, id] = rolePathOf(target, 'x');
  return keys.length === 0 ? `components.${id}.data.` : `components.${id}.data.${keys.join('.')}`;
}

/** V604: `entity`'s primary component (none for an Empty) followed by `items` (a new list). */
export function primaryAnd(entity: Entity, items: readonly ComponentItem[]): ComponentItem[] {
  const r = roleOf(entity);
  const primary = r.kind === 'empty' ? [] : entity.components.filter((c) => c.id === r.id);
  return [...primary, ...items];
}

/** The role data of `entity` (the stored object); throws for an Empty or a missing entity. */
export function roleDataOf(entity: Entity | null | undefined): JsonObject {
  const d = entity ? primaryData(entity) : undefined;
  if (!d) throw new Error(`entity ${entity?.id ?? '(none)'} has no role data`);
  return d;
}

/** The primary type of `entity` (`'empty'` for an Empty). */
export function roleTypeOf(entity: Entity | null | undefined): string {
  if (!entity) throw new Error('no entity');
  const r = roleOf(entity);
  return r.kind === 'empty' ? 'empty' : r.type;
}

/** The kind (sub-type) of `entity`'s role, or undefined. */
export function roleSubOf(entity: Entity | null | undefined): string | undefined {
  if (!entity) throw new Error('no entity');
  const r = roleOf(entity);
  return r.kind === 'primary' ? r.sub : undefined;
}

/** The entity with `id` in `scene` (throws when absent). */
export function entityOf(scene: Scene, id: string): Entity {
  const e = scene.entities.find((x) => x.id === id);
  if (!e) throw new Error(`no entity ${id}`);
  return e;
}

/**
 * The role of `entity` as one `RoleSpec` (type, kind as `sub`, the data without `kind`; an Empty
 * is `{type: 'empty', data: {}}`; compare with `toEqual`).
 */
export function roleSpecOf(entity: Entity | null | undefined): RoleSpec {
  if (!entity) throw new Error('no entity');
  const r = roleOf(entity);
  if (r.kind === 'empty') return { type: 'empty', data: {} };
  const stored = entity.components.find((c) => c.id === r.id)!.data;
  if (r.kind === 'missing' || r.sub === undefined) return { type: r.type, data: stored };
  const data = { ...stored };
  delete data['kind'];
  return { type: r.type, sub: r.sub, data };
}

/** `entity` with its role replaced (a copy; the primary component's id is kept). */
export function withRole(entity: Entity, spec: RoleSpec): Entity {
  const r = roleOf(entity);
  // the role component: the primary, or a Missing one that a builder put as the role (c-<type>)
  const id =
    r.kind === 'primary' || (r.kind === 'missing' && r.id === `c-${r.type}`) ? r.id : undefined;
  const rest = entity.components.filter((c) => c.id !== id);
  const components = roleComponents(spec, rest);
  if (id !== undefined && spec.type !== 'empty') components[0] = { ...components[0]!, id };
  return { ...entity, components };
}

/** An override patch entry for role data keys of the primary `id` (default `c-<type>` of `type`). */
export function rolePatchOf(
  target: Entity | string,
  data: JsonObject,
): { components: { [id: string]: { data: JsonObject } } } {
  const r = typeof target === 'string' ? undefined : roleOf(target);
  const id =
    typeof target === 'string'
      ? componentIdFor(target, () => false)
      : r && r.kind !== 'empty'
        ? r.id
        : 'c-empty';
  return { components: { [id]: { data } } };
}
