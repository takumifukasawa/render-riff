/**
 * A401: scene state migrations (pure; the input is never changed). Version 1 (SC01..T416: an
 * entity = transform + a component map) -> version 2 (decision 0015: an entity is an actor of one
 * type with that type's data, plus extra components):
 *
 *   mesh {primitive, ...} -> Mesh actor, sub-type = primitive (cube), data = the rest
 *   sdf                 -> SDF Object actor
 *   light {kind, ...}   -> Light actor, sub-type = kind, data = the rest
 *   grid                -> Grid actor
 *   vfxLane (any lane)  -> Particles actor        captureSource -> iPhone Source actor
 *   only a transform    -> Empty actor
 *   camera, output (and anything else) -> stay components (legacy; the camera actors come in C401)
 *
 * A v1 entity may carry several of the actor-like components (an op could add a light to a cube).
 * The first of the order above becomes its actor; each further one becomes a child entity with an
 * identity transform (so it renders exactly where it did), id `<id>-<type>` (made unique), named
 * `<name> (<type>)`, placed right after the entity. The result is not validated here
 * (`readScene` validates it).
 */
import { isPlainObject } from './checks';
import { IPHONE_SOURCE_ACTOR } from './defaults';
import { SCENE_VERSION } from './types';

export type SceneMigration =
  { ok: true; scene: unknown; from: number } | { ok: false; problem: string };

/** v1 component -> v2 actor type, in the order that picks an entity's actor. */
const V1_ACTOR_COMPONENTS: readonly (readonly [string, string, string | null])[] = [
  // [v1 component, v2 actor type, the v1 field that becomes the sub-type]
  ['mesh', 'mesh', 'primitive'],
  ['sdf', 'sdf', null],
  ['light', 'light', 'kind'],
  ['grid', 'grid', null],
  ['vfxLane', 'particles', null],
  ['captureSource', IPHONE_SOURCE_ACTOR, null],
];

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function actorFrom(v1: string, value: unknown): Record<string, unknown> {
  const spec = V1_ACTOR_COMPONENTS.find((x) => x[0] === v1)!;
  const data = isPlainObject(value) ? clone(value) : {};
  const subKey = spec[2];
  if (subKey === null) return { type: spec[1], data };
  const sub = data[subKey];
  delete data[subKey];
  return sub === undefined ? { type: spec[1], data } : { type: spec[1], sub, data };
}

/** One v1 entity -> its v2 entity, then the children split off for extra actor components. */
function migrateEntityV1(raw: unknown, taken: Set<string>): unknown[] {
  if (!isPlainObject(raw) || !isPlainObject(raw['components'])) return [raw]; // validation reports it
  const { components, ...rest } = raw;
  const comps = components as Record<string, unknown>;
  const actorKeys = V1_ACTOR_COMPONENTS.map((x) => x[0]).filter((k) => k in comps);
  const others: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(comps)) if (!actorKeys.includes(k)) others[k] = clone(v);
  const [first, ...more] = actorKeys;
  const out: unknown[] = [
    {
      ...clone(rest),
      actor: first === undefined ? { type: 'empty', data: {} } : actorFrom(first, comps[first]),
      components: others,
    },
  ];
  const id = String(raw['id']);
  for (const k of more) {
    let child = `${id}-${k}`;
    for (let n = 2; taken.has(child); n++) child = `${id}-${k}-${n}`;
    taken.add(child);
    out.push({
      id: child,
      name: `${String(raw['name'])} (${k})`,
      parent: id,
      transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
      actor: actorFrom(k, comps[k]),
      components: {},
    });
  }
  return out;
}

/** v1 scene -> v2 scene (structure only). */
export function migrateSceneV1(raw: Record<string, unknown>): Record<string, unknown> {
  const entities = raw['entities'];
  if (!Array.isArray(entities)) return { ...raw, version: 2 };
  const taken = new Set<string>();
  for (const e of entities) if (isPlainObject(e)) taken.add(String(e['id']));
  return { ...raw, version: 2, entities: entities.flatMap((e) => migrateEntityV1(e, taken)) };
}

/** `raw` brought to `SCENE_VERSION` (unchanged when it is already), or why it cannot be. */
export function migrateScene(raw: unknown): SceneMigration {
  if (!isPlainObject(raw)) return { ok: false, problem: 'scene is not an object' };
  const from = raw['version'];
  if (from === SCENE_VERSION) return { ok: true, scene: raw, from };
  if (from === 1) return { ok: true, scene: migrateSceneV1(raw), from };
  if (typeof from === 'number' && from > SCENE_VERSION)
    return {
      ok: false,
      problem: `newer scene version ${from} (this build reads ${SCENE_VERSION})`,
    };
  return { ok: false, problem: `unsupported scene version ${String(from)}` };
}
