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
 *
 * V604: version 5 -> version 6 (decision 0024 A / C, the actor becomes the primary component):
 * each entity's actor `{type, sub, data}` becomes the FIRST component `{id, type, data}`, id
 * `componentIdFor(type, taken)` (`c-<type>`, `c-<type>-2`, ... when taken). `sub` goes into
 * `data.kind`: it overwrites a `kind` key only when the type is registered with kinds; a Missing
 * type keeps its data as-is and gets the sub only when `kind` is free. `empty` becomes no
 * component (its data, normally `{}`, is dropped). A Missing actor becomes a Missing component in
 * the same place. Two registered primaries on one entity are refused by validation.
 *
 * V604 (decision 0024 C "Earlier steps"): the v1 -> v4 steps do not call `defaults.ts`; the
 * default entities they append (Main Camera, iPhone / Orbit Camera, Post Process Volume) are the
 * frozen v5-shaped copies below, so a later change to the defaults cannot change an old step.
 *
 * V605: version 6 -> version 7 (decision 0024 B / C, rotation stored in degrees): each entity's
 * `transform.r` quaternion becomes Euler degrees (YXZ), the principal triple (x in [-90, 90], y
 * and z in (-180, 180]; at |x| = 90, z = 0 with the roll folded into y), rounded to
 * `ROTATION_TIDY` like the defaults (`rotation.ts`). An `r` that is not 4 finite numbers is left
 * alone (validation reports it).
 *
 * G1d: version 7 -> version 8 (decision 0043 #6, `vfx-instances.ts` `migrateSceneV7`): one
 * `particles` entity per lane the app ran from its lane config, appended at the root.
 */
import { finiteTuple, isPlainObject } from './checks';
import { componentIdFor } from './components';
import { sceneRegistry } from './core';
import { KIND_KEY, type SceneRegistry } from './registry';
import { quatToEulerDeg } from './rotation';
import { SCENE_VERSION } from './types';
import { migrateSceneV7 } from './vfx-instances';

// --- frozen v5-shaped defaults of the v1 -> v4 steps (decision 0024 C) -------------------------

const CAMERA_ACTOR = 'camera';
const VIRTUAL_CAMERA_ACTOR = 'virtualCamera';
const IPHONE_CAMERA_ACTOR = 'iphoneCamera';
const IPHONE_SOURCE_ACTOR = 'iphoneSource';
const POST_PROCESS_ACTOR = 'postProcess';
const POST_PROCESS_ENTITY_ID = 'post-process';
const V3_DEFAULT_IDS = { main: 'main-camera', iphone: 'iphone-camera', orbit: 'orbit-camera' };
const V3_LENS = { fov: 40, near: 0.05, far: 100 } as const;

const v3CameraData = (live: string | null = null) => ({ live, blend: 1, ...V3_LENS });
const v3VirtualCameraData = (blendIn: number | null = null) => ({
  enabled: true,
  ...V3_LENS,
  blendIn,
});
const v3Identity = () => ({ t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] });

/** C401's default cameras as v2 -> v3 appended them (v5 shape: the component list). */
function v3DefaultCameraEntities(ids: typeof V3_DEFAULT_IDS): Record<string, unknown>[] {
  const root = (id: string, name: string, actor: unknown) => ({
    id,
    name,
    parent: null,
    transform: v3Identity(),
    actor,
    components: [] as unknown[],
  });
  return [
    root(ids.main, 'Main Camera', { type: CAMERA_ACTOR, data: v3CameraData(ids.iphone) }),
    root(ids.iphone, 'iPhone Camera', {
      type: IPHONE_CAMERA_ACTOR,
      data: { enabled: true, blendIn: 0.5 },
    }),
    {
      ...root(ids.orbit, 'Orbit Camera', {
        type: VIRTUAL_CAMERA_ACTOR,
        data: v3VirtualCameraData(2),
      }),
      components: [
        {
          id: 'c-orbit',
          type: 'orbit',
          data: {
            target: null,
            distance: { param: 'camera.orbitDistance' },
            yaw: { param: 'camera.orbitYaw' },
            pitch: { param: 'camera.orbitPitch' },
            lag: 0,
          },
        },
      ],
    },
  ];
}

type V4PostField = {
  id: string;
  kind: 'bool' | 'float' | 'int' | 'enum' | 'color';
  def: unknown;
  options?: readonly string[];
};
const V4_TONEMAP_MODES = ['aces', 'narkowicz', 'neutral', 'none'];
/** P401's Post Process Volume fields as v3 -> v4 wrote them (id, kind, default). */
const V4_POST_FIELDS: readonly V4PostField[] = [
  ['bloom.enabled', 'bool', true],
  ['bloom.threshold', 'float', 1],
  ['bloom.knee', 'float', 0.5],
  ['bloom.intensity', 'float', 1],
  ['bloom.spread', 'float', 0.7],
  ['bloom.tint', 'color', [1, 1, 1]],
  ['bloom.levels', 'int', 7],
  ['tonemap.mode', 'enum', 'aces', V4_TONEMAP_MODES],
  ['tonemap.exposure', 'float', 0],
  ['grade.recolor.enabled', 'bool', false],
  ['grade.recolor.amount', 'float', 1],
  ['grade.recolor.dark', 'color', [0.02, 0.02, 0.08]],
  ['grade.recolor.mid', 'color', [0.6, 0.15, 0.35]],
  ['grade.recolor.light', 'color', [1, 0.9, 0.6]],
  ['grade.blackout', 'float', 0],
  ['grade.vignette.intensity', 'float', 0],
  ['grade.vignette.smoothness', 'float', 0.6],
  ['grade.ca.amount', 'float', 0],
  ['grade.ca.radial', 'float', 1],
  ['grade.lut.strength', 'float', 0],
  ['grade.user0', 'float', 0],
  ['grade.user1', 'float', 0],
  ['grade.user2', 'float', 0],
  ['grade.user3', 'float', 0],
  // FP1, T420: fields added later; the migrated default scene must equal the current default scene
  ['fullpass.enabled', 'bool', false],
  ['fullpass.mode', 'enum', 'scene', ['scene', 'post']],
  ['fullpass.blend', 'enum', 'replace', ['replace', 'add']],
  ['fullpass.scale', 'float', 1],
  ['fullpass.p0', 'float', 0],
  ['fullpass.p1', 'float', 0],
  ['fullpass.p2', 'float', 0],
  ['fullpass.p3', 'float', 0],
  ['fullpass.p4', 'float', 0],
  ['fullpass.p5', 'float', 0],
  ['fullpass.p6', 'float', 0],
  ['fullpass.p7', 'float', 0],
  ['aa.fxaa', 'bool', false],
].map(([id, kind, def, options]) => ({ id, kind, def, options }) as V4PostField);

function v4PostValueOk(f: V4PostField, v: unknown): boolean {
  switch (f.kind) {
    case 'bool':
      return typeof v === 'boolean';
    case 'float':
      return typeof v === 'number' && Number.isFinite(v);
    case 'int':
      return typeof v === 'number' && Number.isInteger(v);
    case 'enum':
      return typeof v === 'string' && (f.options ?? []).includes(v);
    case 'color':
      return (
        Array.isArray(v) &&
        v.length === 3 &&
        v.every((x) => typeof x === 'number' && Number.isFinite(x))
      );
  }
}

/** P401's volume as v3 -> v4 appended it (v5 shape), holding `values` (by param id). */
function v4PostProcessEntity(
  id: string,
  values: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  const data: Record<string, unknown> = { enabled: true };
  const put = (path: string, v: unknown) => {
    const keys = path.split('.');
    let cur = data;
    for (const k of keys.slice(0, -1)) {
      if (!isPlainObject(cur[k])) cur[k] = {};
      cur = cur[k] as Record<string, unknown>;
    }
    cur[keys[keys.length - 1]!] = clone(v);
  };
  for (const f of V4_POST_FIELDS) put(f.id, v4PostValueOk(f, values[f.id]) ? values[f.id] : f.def);
  const lut = values['grade.lut.path'];
  put('grade.lut.path', typeof lut === 'string' && lut.length <= 512 ? lut : '');
  return {
    id,
    name: 'Post Process Volume',
    parent: null,
    transform: v3Identity(),
    actor: { type: POST_PROCESS_ACTOR, data },
    components: [],
  };
}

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
      : V3_LENS.fov;
  const near = finitePos(v['near'], V3_LENS.near);
  const farRaw = finitePos(v['far'], V3_LENS.far);
  const lens = { fov, near, far: farRaw > near ? farRaw : near * 1000 };
  return v['role'] === 'scene'
    ? { type: VIRTUAL_CAMERA_ACTOR, data: { ...v3VirtualCameraData(), ...lens } }
    : { type: CAMERA_ACTOR, data: { ...v3CameraData(), ...lens } };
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
      main: unique(V3_DEFAULT_IDS.main),
      iphone: unique(V3_DEFAULT_IDS.iphone),
      orbit: unique(V3_DEFAULT_IDS.orbit),
    };
    const [main, iphone, orbit] = v3DefaultCameraEntities(ids);
    if (!hasCamera)
      out.push(
        hasVirtual ? { ...main!, actor: { type: CAMERA_ACTOR, data: v3CameraData() } } : main,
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
    entities: [...entities, v4PostProcessEntity(id, input.postValues)],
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

/** One v5 entity -> its v6 entity (the actor becomes the first component; see the header). */
function migrateEntityV5(e: unknown, registry: SceneRegistry): unknown {
  if (!isPlainObject(e) || !('actor' in e)) return e; // validation reports it
  const { actor, ...rest } = e;
  if (!Array.isArray(e['components'])) return e;
  if (!isPlainObject(actor) || typeof actor['type'] !== 'string') return e;
  const list = clone(e['components']) as unknown[];
  const type = actor['type'];
  if (type === 'empty') return { ...clone(rest), components: list };
  const data: Record<string, unknown> = isPlainObject(actor['data']) ? clone(actor['data']) : {};
  const sub = actor['sub'];
  if (sub !== undefined) {
    const kinded = (registry.components.get(type)?.kinds.length ?? 0) > 0;
    if (kinded || !(KIND_KEY in data)) data[KIND_KEY] = sub;
  }
  const taken = (id: string) => list.some((c) => isPlainObject(c) && c['id'] === id);
  return { ...clone(rest), components: [{ id: componentIdFor(type, taken), type, data }, ...list] };
}

/** v5 scene -> v6 scene: the actor becomes the primary component (see the header). */
export function migrateSceneV5(
  raw: Record<string, unknown>,
  registry: SceneRegistry = sceneRegistry,
): Record<string, unknown> {
  const entities = raw['entities'];
  if (!Array.isArray(entities)) return { ...raw, version: 6 };
  return { ...raw, version: 6, entities: entities.map((e) => migrateEntityV5(e, registry)) };
}

/** One v6 entity -> its v7 entity (the quaternion becomes principal YXZ degrees). */
function migrateEntityV6(e: unknown): unknown {
  if (!isPlainObject(e) || !isPlainObject(e['transform'])) return e; // validation reports it
  const r = e['transform']['r'];
  if (!finiteTuple(r, 4)) return e;
  return { ...clone(e), transform: { ...clone(e['transform']), r: quatToEulerDeg(r as number[]) } };
}

/** v6 scene -> v7 scene: `transform.r` in degrees (see the header). */
export function migrateSceneV6(raw: Record<string, unknown>): Record<string, unknown> {
  const entities = raw['entities'];
  if (!Array.isArray(entities)) return { ...raw, version: 7 };
  return { ...raw, version: 7, entities: entities.map(migrateEntityV6) };
}

/**
 * `raw` brought to `SCENE_VERSION` (unchanged when it is already), or why it cannot be.
 * `registry`: the types this build knows (v5 -> v6 puts a sub into `kind` by them).
 */
export function migrateScene(
  raw: unknown,
  input: SceneMigrationInput = {},
  registry: SceneRegistry = sceneRegistry,
): SceneMigration {
  if (!isPlainObject(raw)) return { ok: false, problem: 'scene is not an object' };
  const from = raw['version'];
  if (from === SCENE_VERSION) return { ok: true, scene: raw, from };
  const to8 = (s: Record<string, unknown>) =>
    migrateSceneV7(migrateSceneV6(migrateSceneV5(migrateSceneV4(s), registry)));
  if (from === 7) return { ok: true, scene: migrateSceneV7(raw), from };
  if (from === 6) return { ok: true, scene: migrateSceneV7(migrateSceneV6(raw)), from };
  if (from === 5)
    return { ok: true, scene: migrateSceneV7(migrateSceneV6(migrateSceneV5(raw, registry))), from };
  if (from === 4) return { ok: true, scene: to8(raw), from };
  if (from === 3) return { ok: true, scene: to8(migrateSceneV3(raw, input)), from };
  if (from === 2) return { ok: true, scene: to8(migrateSceneV3(migrateSceneV2(raw), input)), from };
  if (from === 1)
    return {
      ok: true,
      scene: to8(migrateSceneV3(migrateSceneV2(migrateSceneV1(raw)), input)),
      from,
    };
  if (typeof from === 'number' && from > SCENE_VERSION)
    return {
      ok: false,
      problem: `newer scene version ${from} (this build reads ${SCENE_VERSION})`,
    };
  return { ok: false, problem: `unsupported scene version ${String(from)}` };
}
