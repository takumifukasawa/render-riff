/**
 * V603 (decision 0024): test-only builders and readers for scene entities. NOT exported from
 * `index.ts`; tests import `@render-riff/scene/src/test-builders` (desktop tests, e2e specs).
 *
 * Tests never write the actor / primary component shape or the stored rotation by hand: they
 * build entities with `testEntity`, address role data with `rolePathOf`, read it with
 * `roleDataOf` / `roleTypeOf` / `roleSubOf`, and write rotation literals with `rot`. The scene
 * v6 / v7 switches then change this file instead of every test. Tests ABOUT the old shape
 * (migration fixtures, validation of the `actor` field, file key order) keep their literals.
 */
import { primaryData, primaryDataPath, roleOf } from './role';
import { rotationFromQuat, rotationQuat } from './math';
import type { ComponentItem, Entity, JsonObject, Quat, Scene, Transform, Vec3 } from './types';

/** An entity's role (type, optional kind, data) as one value, for helpers that take it. */
export type RoleSpec = { readonly type: string; readonly sub?: string; readonly data: JsonObject };

/** Build a `RoleSpec` (`type` 'empty' = no role). */
export function roleSpec(type: string, sub?: string, data: JsonObject = {}): RoleSpec {
  return sub === undefined ? { type, data } : { type, sub, data };
}

/** The stored rotation for Euler degrees (XYZ read order: pitch x, yaw y, roll z; YXZ applied). */
export function rot(x = 0, y = 0, z = 0): Transform['r'] {
  const h = Math.PI / 360;
  const [sx, cx, sy, cy, sz, cz] = [
    Math.sin(x * h),
    Math.cos(x * h),
    Math.sin(y * h),
    Math.cos(y * h),
    Math.sin(z * h),
    Math.cos(z * h),
  ];
  // q = qy * qx * qz
  const q: Quat = [
    cy * sx * cz + sy * cx * sz,
    sy * cx * cz - cy * sx * sz,
    cy * cx * sz - sy * sx * cz,
    cy * cx * cz + sy * sx * sz,
  ];
  return rotationFromQuat(q);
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
    actor: spec.sub === undefined ? { type: spec.type, data: spec.data } : { ...spec },
    components: init.components ?? [],
  };
  if (init.source !== undefined) e.source = init.source;
  return e;
}

/** An op / override path into role data (`['actor', 'data', key, ...]` in v5). */
export type RolePath = ['actor', 'data', string, ...string[]];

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
  const base = typeof target === 'string' ? ['actor', 'data'] : primaryDataPath(target);
  return [...base, ...keys];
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

/** The role of `entity` as one `RoleSpec` (the stored object for v5; compare with `toEqual`). */
export function roleSpecOf(entity: Entity | null | undefined): RoleSpec {
  if (!entity) throw new Error('no entity');
  return entity.actor as RoleSpec;
}

/** `entity` with its role replaced (a copy). */
export function withRole(entity: Entity, spec: RoleSpec): Entity {
  return {
    ...entity,
    actor: spec.sub === undefined ? { type: spec.type, data: spec.data } : { ...spec },
  };
}

/** An override patch entry for role data keys (`{ actor: { data } }` in v5). */
export function rolePatchOf(data: JsonObject): { actor: { data: JsonObject } } {
  return { actor: { data } };
}
