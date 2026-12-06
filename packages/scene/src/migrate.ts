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
 *   camera, output (and anything else) -> stay components (C401's v2 -> v3 converts `camera`)
 *
 * A v1 entity may carry several of the actor-like components (an op could add a light to a cube).
 * The first of the order above becomes its actor; each further one becomes a child entity with an
 * identity transform (so it renders exactly where it did), id `<id>-<type>` (made unique), named
 * `<name> (<type>)`, placed right after the entity. The result is not validated here
 * (`readScene` validates it).
 *
 * C401: version 2 -> version 3 (the camera actors, decision 0015 "Cameras"):
 *
 *   legacy `camera` component {fov (rad), near, far, role} -> a camera actor with that lens
 *     (fov in degrees; a param fov becomes the default 40): role `game` -> Camera (live null),
 *     role `scene` -> Virtual Camera. On an Empty it becomes the entity's actor; on another actor
 *     a child `<id>-camera` (identity transform) is split off, as v1 -> v2 does.
 *   legacy `output` component: kept as it is (registered, never read, not addable; the render
 *     resolution is the app setting, the rendered camera is the Camera actor).
 *   no Camera actor -> the default Main Camera is appended; no virtual camera -> the default
 *     iPhone Camera + Orbit Camera too, and the first Camera with no live takes the iPhone Camera
 *     (so an A401 scene renders as the old phone / free rig did). Ids: the defaults', made unique.
 *
 * P401: version 3 -> version 4 (the Post Process Volume, decision 0015 addendum Q68): a scene
 * without a `postProcess` actor gets one appended at the root (id `post-process`, made unique),
 * holding `input.postValues` (the values the app had: main passes the last-good params; a missing
 * or ill-typed value is the default), so the migrated scene renders the look it had. Pure.
 *
 * SA01: version 4 -> version 5 (decision 0022 A, the component list): each entity's component map
 * `{[type]: data}` becomes the list `[{id, type, data}]` in the map's key order, ids `c-<type>`
 * (`componentIdFor`; deterministic like the entity ids above, so a file reads the same each time).
 * An entity whose `components` is not a map is left alone (an array already is v5: the default
 * entities the earlier steps append; anything else: validation reports it).
 */
import { isPlainObject } from './checks';
import {
  CAMERA_ACTOR,
  DEFAULT_CAMERA_FAR,
  DEFAULT_CAMERA_FOV,
  DEFAULT_CAMERA_NEAR,
  IPHONE_CAMERA_ACTOR,
  VIRTUAL_CAMERA_ACTOR,
} from './cameras';
import {
  defaultCameraData,
  defaultCameraEntities,
  defaultPostProcessEntity,
  defaultVirtualCameraData,
  DEFAULT_ENTITY_IDS,
  IPHONE_SOURCE_ACTOR,
} from './defaults';
import { componentIdFor } from './components';
import { POST_PROCESS_ACTOR, POST_PROCESS_ENTITY_ID } from './post-process';
import { SCENE_VERSION } from './types';

/** What a migration may need from outside the file (all optional). */
export type SceneMigrationInput = {
  /**
   * P401 (v3 -> v4): the post / grade param values the app had (last-good params by id,
   * `grade.lut.path` = the LUT file); absent = the defaults.
   */
  postValues?: Readonly<Record<string, unknown>>;
};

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

const finitePos = (v: unknown, d: number): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : d;

/** A legacy `camera` component -> its camera actor (Camera for role `game`, else Virtual Camera). */
function cameraActorFromLegacy(c: unknown): Record<string, unknown> {
  const v = isPlainObject(c) ? c : {};
  const fovRad = v['fov'];
  const fov =
    typeof fovRad === 'number' && fovRad > 0 && fovRad < Math.PI
      ? (fovRad * 180) / Math.PI
      : DEFAULT_CAMERA_FOV;
  const near = finitePos(v['near'], DEFAULT_CAMERA_NEAR);
  const farRaw = finitePos(v['far'], DEFAULT_CAMERA_FAR);
  const lens = { fov, near, far: farRaw > near ? farRaw : near * 1000 };
  return v['role'] === 'scene'
    ? { type: VIRTUAL_CAMERA_ACTOR, data: { ...defaultVirtualCameraData(), ...lens } }
    : { type: CAMERA_ACTOR, data: { ...defaultCameraData(), ...lens } };
}

const VIRTUAL_TYPES: ReadonlySet<string> = new Set([VIRTUAL_CAMERA_ACTOR, IPHONE_CAMERA_ACTOR]);
const actorTypeOf = (e: unknown): unknown =>
  isPlainObject(e) && isPlainObject(e['actor']) ? e['actor']['type'] : undefined;

/** v2 scene -> v3 scene (structure only; see the header). */
export function migrateSceneV2(raw: Record<string, unknown>): Record<string, unknown> {
  const entities = raw['entities'];
  if (!Array.isArray(entities)) return { ...raw, version: 3 };
  const taken = new Set<string>();
  for (const e of entities) if (isPlainObject(e)) taken.add(String(e['id']));
  const unique = (id: string): string => {
    let out = id;
    for (let n = 2; taken.has(out); n++) out = `${id}-${n}`;
    taken.add(out);
    return out;
  };
  const out: unknown[] = [];
  for (const raw0 of entities) {
    const comps = isPlainObject(raw0) ? raw0['components'] : undefined;
    if (!isPlainObject(raw0) || !isPlainObject(comps) || !('camera' in comps)) {
      out.push(raw0);
      continue;
    }
    const { camera, ...rest } = comps;
    const actor = cameraActorFromLegacy(camera);
    const e = clone(raw0);
    e['components'] = clone(rest);
    if (actorTypeOf(raw0) === 'empty') {
      e['actor'] = actor;
      out.push(e);
      continue;
    }
    out.push(e);
    const id = String(raw0['id']);
    out.push({
      id: unique(`${id}-camera`),
      name: `${String(raw0['name'])} (camera)`,
      parent: id,
      transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
      actor,
      components: {},
    });
  }
  const hasCamera = out.some((e) => actorTypeOf(e) === CAMERA_ACTOR);
  const hasVirtual = out.some((e) => VIRTUAL_TYPES.has(actorTypeOf(e) as string));
  if (!hasCamera || !hasVirtual) {
    const ids = {
      main: unique(DEFAULT_ENTITY_IDS.mainCamera),
      iphone: unique(DEFAULT_ENTITY_IDS.iphoneCamera),
      orbit: unique(DEFAULT_ENTITY_IDS.orbitCamera),
    };
    const [main, iphone, orbit] = defaultCameraEntities(ids);
    if (!hasCamera)
      out.push(
        hasVirtual ? { ...main!, actor: { type: CAMERA_ACTOR, data: defaultCameraData() } } : main,
      );
    if (!hasVirtual) {
      out.push(iphone, orbit);
      const i = out.findIndex((e) => actorTypeOf(e) === CAMERA_ACTOR);
      const first = clone(out[i]) as { actor: { data: Record<string, unknown> } };
      if (first.actor.data['live'] === null || first.actor.data['live'] === undefined) {
        first.actor.data['live'] = ids.iphone;
        out[i] = first;
      }
    }
  }
  return { ...raw, version: 3, entities: out };
}

/** v3 scene -> v4 scene: a Post Process Volume holding `input.postValues` (see the header). */
export function migrateSceneV3(
  raw: Record<string, unknown>,
  input: SceneMigrationInput = {},
): Record<string, unknown> {
  const entities = raw['entities'];
  if (!Array.isArray(entities)) return { ...raw, version: 4 };
  if (entities.some((e) => actorTypeOf(e) === POST_PROCESS_ACTOR))
    return { ...raw, version: 4, entities: [...entities] };
  const taken = new Set<string>();
  for (const e of entities) if (isPlainObject(e)) taken.add(String(e['id']));
  let id = POST_PROCESS_ENTITY_ID;
  for (let n = 2; taken.has(id); n++) id = `${POST_PROCESS_ENTITY_ID}-${n}`;
  return {
    ...raw,
    version: 4,
    entities: [...entities, defaultPostProcessEntity(id, input.postValues)],
  };
}

/** v4 scene -> v5 scene: component maps -> component lists (see the header). */
export function migrateSceneV4(raw: Record<string, unknown>): Record<string, unknown> {
  const entities = raw['entities'];
  if (!Array.isArray(entities)) return { ...raw, version: 5 };
  const out = entities.map((e: unknown) => {
    if (!isPlainObject(e) || !isPlainObject(e['components'])) return e;
    const list: { id: string; type: string; data: unknown }[] = [];
    for (const [type, data] of Object.entries(e['components']))
      list.push({
        id: componentIdFor(type, (x) => list.some((c) => c.id === x)),
        type,
        data: clone(data),
      });
    return { ...e, components: list };
  });
  return { ...raw, version: 5, entities: out };
}

/** `raw` brought to `SCENE_VERSION` (unchanged when it is already), or why it cannot be. */
export function migrateScene(raw: unknown, input: SceneMigrationInput = {}): SceneMigration {
  if (!isPlainObject(raw)) return { ok: false, problem: 'scene is not an object' };
  const from = raw['version'];
  if (from === SCENE_VERSION) return { ok: true, scene: raw, from };
  const to5 = (s: Record<string, unknown>) => migrateSceneV4(s);
  if (from === 1)
    return {
      ok: true,
      scene: to5(migrateSceneV3(migrateSceneV2(migrateSceneV1(raw)), input)),
      from,
    };
  if (from === 2) return { ok: true, scene: to5(migrateSceneV3(migrateSceneV2(raw), input)), from };
  if (from === 3) return { ok: true, scene: to5(migrateSceneV3(raw, input)), from };
  if (from === 4) return { ok: true, scene: to5(raw), from };
  if (typeof from === 'number' && from > SCENE_VERSION)
    return {
      ok: false,
      problem: `newer scene version ${from} (this build reads ${SCENE_VERSION})`,
    };
  return { ok: false, problem: `unsupported scene version ${String(from)}` };
}
