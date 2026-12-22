/**
 * G1d (decision 0043 #6): VFX lanes are scene entities. A `particles` component names an effect
 * file (`lane` = `<name>` of the project's `vfx/<name>.vfx.json`, or `free-particles`, the
 * stage-1 particles); each entity that references an effect file owns one lane (its own particle
 * pool and ParamSet). The lane id is the entity id, so the lane's params are
 * `vfx.<entity id>.throttle` and `vfx.<entity id>.<module id>.<param>`. The component may override
 * the effect file's values for its entity (`params`, `throttle`): the overrides are the defaults of
 * the lane's live params.
 *
 * Before G1d the app ran four lanes from its lane config (`lanes.config.json`) whatever the scene
 * held, with params `vfx.<effect id>.*`. Scene version 8 makes them entities: a v7 scene gets one
 * `particles` entity per old lane, id = the old lane id (made unique), so a project's MIDI /
 * timeline bindings keep their ids (`rewriteVfxParamId` maps the ones whose id was taken, and
 * reports the ones it cannot map). The default scene holds the same four.
 */
import { isId, isPlainObject } from './checks';
import type { Entity, VfxParamOverrides } from './types';

/** `defaults.ts` FREE_PARTICLES_LANE (not imported: defaults.ts imports this module). */
const FREE_PARTICLES_LANE = 'free-particles';
/** The effect they run (packages/features `effectIdOfLane`; that package imports this one). */
const FREE_PARTICLES_EFFECT = 'freeParticles';

/** The lanes the app ran before G1d (old lane config order), with the entity names they get. */
export const LEGACY_VFX_LANES: readonly { readonly lane: string; readonly name: string }[] = [
  { lane: 'pointcloud', name: 'PointCloud' },
  { lane: 'voxels', name: 'Voxels' },
  { lane: 'trails', name: 'Trails' },
  { lane: 'pointcloudAvoid', name: 'PointCloud Avoid' },
];

const PARTICLES = 'particles';

/** One VFX lane of a scene: entity `id` runs effect file `effect`. */
export type VfxInstance = {
  id: string;
  effect: string;
  enabled: boolean;
  /** The entity's param overrides (`data.params`); absent = none. */
  params?: VfxParamOverrides;
  /** The entity's saved Throttle (`data.throttle`); absent = the lane starts at 0. */
  throttle?: number;
};

/** A key of `data.params`: it becomes one segment of a dotted param id / scene path. */
const isOverrideKey = (k: string): boolean => isId(k) && !k.includes('.');

/**
 * Why `d.params` / `d.throttle` of a `particles` component are malformed, or null. Only the shape:
 * whether the effect has the module / param is known when the lane is made (packages/vfx
 * `filterLaneOverrides` drops what does not fit).
 */
export function vfxOverridesProblem(d: Record<string, unknown>): string | null {
  const t = d['throttle'];
  if (t !== undefined && !(typeof t === 'number' && t >= 0 && t <= 1))
    return 'throttle must be a number in 0..1';
  const params = d['params'];
  if (params === undefined) return null;
  if (!isPlainObject(params)) return 'params must be an object {"<module id>": {"<param>": value}}';
  for (const [module, values] of Object.entries(params)) {
    if (!isOverrideKey(module)) return `params: key ${JSON.stringify(module)} is not a module id`;
    if (!isPlainObject(values)) return `params.${module} must be an object {"<param>": value}`;
    for (const [name, v] of Object.entries(values)) {
      if (!isOverrideKey(name))
        return `params.${module}: key ${JSON.stringify(name)} is not a param name`;
      if (typeof v !== 'boolean' && typeof v !== 'string' && !Number.isFinite(v))
        return `params.${module}.${name} must be a finite number, a boolean or a string`;
    }
  }
  return null;
}

/**
 * Scripts and timelines cannot write `data.params` / `data.throttle` of a `particles` component
 * (`keys` = the path under `data`): the overrides are the DEFAULTS of the lane's live params, so a
 * write per frame would reset the live values per frame. Returns why, naming the live param to
 * drive instead; null = another field.
 */
export function vfxOverrideWriteProblem(
  entity: string,
  item: { type: string; data: Record<string, unknown> },
  keys: readonly string[],
): string | null {
  if (item.type !== PARTICLES || (keys[0] !== 'params' && keys[0] !== 'throttle')) return null;
  const free = item.data['lane'] === FREE_PARTICLES_LANE;
  const param =
    keys[0] === 'throttle'
      ? 'throttle'
      : free
        ? '<param>'
        : `${keys[1] ?? '<module>'}.${keys[2] ?? '<param>'}`;
  return `scripts and timelines cannot write a VFX override; drive the live param vfx.${free ? FREE_PARTICLES_LANE : entity}.${param} instead`;
}

function particlesDataOf(e: unknown): Record<string, unknown> | null {
  if (!isPlainObject(e) || !Array.isArray(e['components'])) return null;
  const c = e['components'].find((x) => isPlainObject(x) && x['type'] === PARTICLES);
  return isPlainObject(c) && isPlainObject(c['data']) ? c['data'] : null;
}

/** Which entities count as lanes. */
export type VfxInstanceOptions = {
  /** Also the `free-particles` entities, as lanes of effect `freeParticles` (default false). */
  freeParticles?: boolean;
};

/**
 * The VFX lanes of `scene` in hierarchy order: every entity with a `particles` component whose
 * `lane` names an effect file (`free-particles` only with `opts.freeParticles`). Absent `enabled`
 * = on.
 */
export function vfxInstancesOf(
  scene: { entities: readonly unknown[] },
  opts: VfxInstanceOptions = {},
): VfxInstance[] {
  const out: VfxInstance[] = [];
  for (const e of scene.entities) {
    const d = particlesDataOf(e);
    const lane = d?.['lane'];
    if (!d || typeof lane !== 'string' || lane === '') continue;
    const free = lane === FREE_PARTICLES_LANE;
    if (free && !opts.freeParticles) continue;
    const { params, throttle } = d;
    out.push({
      id: String((e as { id: unknown }).id),
      effect: free ? FREE_PARTICLES_EFFECT : lane,
      enabled: d['enabled'] !== false,
      ...(isPlainObject(params) ? { params: params as VfxParamOverrides } : {}),
      ...(typeof throttle === 'number' ? { throttle } : {}),
    });
  }
  return out;
}

/**
 * The id of the first `free-particles` entity: the scene layer, then the runtime layer, each in
 * hierarchy order; `enabled: false` counts. Null when there is none. `vfx.free-particles.*` is
 * this entity's.
 */
export function firstFreeParticlesEntity(
  scene: { entities: readonly unknown[] },
  runtime?: { entities: readonly unknown[] } | null,
): string | null {
  for (const layer of [scene, runtime])
    for (const e of layer?.entities ?? [])
      if (particlesDataOf(e)?.['lane'] === FREE_PARTICLES_LANE)
        return String((e as { id: unknown }).id);
  return null;
}

/** The v8 entity of an old lane (`particles`, enabled; the lane's Throttle starts at 0). */
export function legacyVfxLaneEntity(id: string, lane: string, name: string): Entity {
  return {
    id,
    name,
    parent: null,
    transform: { t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] },
    components: [{ id: 'c-particles', type: PARTICLES, data: { lane, enabled: true } }],
  };
}

/** v7 scene -> v8 scene: one `particles` entity per old lane, appended at the root (see header). */
export function migrateSceneV7(raw: Record<string, unknown>): Record<string, unknown> {
  const entities = raw['entities'];
  if (!Array.isArray(entities)) return { ...raw, version: 8 };
  const taken = new Set<string>();
  for (const e of entities) if (isPlainObject(e)) taken.add(String(e['id']));
  const added = LEGACY_VFX_LANES.map(({ lane, name }) => {
    let id = lane;
    for (let n = 2; taken.has(id); n++) id = `${lane}-${n}`;
    taken.add(id);
    return legacyVfxLaneEntity(id, lane, name);
  });
  return { ...raw, version: 8, entities: [...entities, ...added] };
}

/** Result of `rewriteVfxParamId`: the id to use, or why the binding cannot follow. */
export type VfxParamIdRewrite =
  { ok: true; id: string; changed: boolean } | { ok: false; warning: string };

/**
 * A MIDI / timeline binding's param id in `scene` (G1d). `vfx.<x>.<rest>` where `x` is a lane
 * entity stays; where `x` is an old lane (an effect id) it moves to the lane entity of that
 * effect: the one whose id is `x`, else the only one running effect `x` (several = ambiguous).
 * Ids outside `vfx.` and the free particles' `vfx.free-particles.*` stay. A `vfx.` id that maps
 * to nothing is a warning (the binding is kept as it is, it moves nothing). The id of a
 * `free-particles` entity is a lane's only with `opts.freeParticles`.
 */
export function rewriteVfxParamId(
  id: string,
  scene: { entities: readonly unknown[] },
  opts: VfxInstanceOptions = {},
): VfxParamIdRewrite {
  const same = { ok: true as const, id, changed: false };
  if (!id.startsWith('vfx.')) return same;
  const dot = id.indexOf('.', 4);
  if (dot < 0) return same;
  const x = id.slice(4, dot);
  const rest = id.slice(dot + 1);
  if (x === FREE_PARTICLES_LANE) return same;
  if (vfxInstancesOf(scene, opts).some((i) => i.id === x)) return same;
  const instances = vfxInstancesOf(scene);
  const running = instances.filter((i) => i.effect === x);
  if (running.length === 1) return { ok: true, id: `vfx.${running[0]!.id}.${rest}`, changed: true };
  if (running.length > 1)
    return {
      ok: false,
      warning: `${id}: ${running.length} entities run effect "${x}" (${running.map((i) => i.id).join(', ')}); bind one of vfx.<entity id>.${rest}`,
    };
  return { ok: false, warning: `${id}: no entity runs a VFX lane "${x}" in this scene` };
}

/**
 * Rewrite a list of binding ids (MIDI slots, timeline param tracks): the new ids (same order, an
 * id that cannot follow is kept) and one warning per id that cannot.
 */
export function rewriteVfxParamIds<T extends string | null>(
  ids: readonly T[],
  scene: { entities: readonly unknown[] },
  opts: VfxInstanceOptions = {},
): { ids: T[]; warnings: string[] } {
  const warnings: string[] = [];
  const out = ids.map((id) => {
    if (id === null) return id;
    const r = rewriteVfxParamId(id, scene, opts);
    if (!r.ok) {
      warnings.push(r.warning);
      return id;
    }
    return r.id as T;
  });
  return { ids: out, warnings };
}
