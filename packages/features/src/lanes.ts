/**
 * X1-5 (decision 0030 §2): the VFX lanes' renderer-neutral data. The lane-config schema + its
 * structural parser, lane ids, the Throttle param id and each lane effect's display name and
 * default `update` body (the authored GLSL of slot `lane.update`). A renderer adds its own checks
 * to the parser (`parseLaneConfig(v, { effects, checkEntry })`: the WebGPU one validates the param
 * overrides against its block graph, packages/vfx `parseLaneConfig`).
 *
 * Config (the app's `apps/desktop/src/shared/lanes.config.json`, version 2):
 *   { "version": 2, "lanes": [ { "effect": "<effect id>",
 *                                "params": { "<node id>": { "<param>": value } } } ] }
 * Lane id = effect id. Version 1 (`throttleMidiSlot`) is retired: a lane's Throttle is the param
 * `vfx.<effect>.throttle`, bound to a control slot by the host's slot -> param id targets.
 */
import { LANE_EFFECTS, LANE_EFFECT_NAMES } from './catalogue';
import { FREE_PARTICLES_LANE } from '@render-riff/scene';

/** A lane effect of the catalogue (`LANE_EFFECTS`; the editor lane list, not a feature id since G0d). */
export type LaneEffect = (typeof LANE_EFFECTS)[number];

/** A lane param override value (an effect node param). */
export type LaneParamValue = number | boolean | string;

export type LaneConfigEntry = {
  effect: string;
  params: Record<string, Record<string, LaneParamValue>>;
};

export const LANE_CONFIG_VERSION = 2;

export type LaneConfig = {
  version: typeof LANE_CONFIG_VERSION;
  lanes: LaneConfigEntry[];
};

/** The per-lane Throttle param (0..1); global id `vfx.<lane>.throttle`. */
export const THROTTLE_PARAM = 'throttle';

/** The free-particles lane (stage 1's particles; not an effect of the lane config). */
export const FREE_PARTICLES_LANE_ID: typeof FREE_PARTICLES_LANE = FREE_PARTICLES_LANE;

/** Free-particles count before any override (the stage-1 template's `PARTICLE_COUNT`). */
export const FREE_PARTICLES_DEFAULT_COUNT = 1_000_000;

export const POINT_CLOUD_UPDATE = `// PointCloud update: return an acceleration (m/s^2) for one particle.
// Visible: time, deltaTime, throttle, midi[16], particleIndex, particleSeed, particleColor.
vec3 update(vec3 position, vec3 velocity, float age, float lifetime, float time) {
    return vec3(0.0);
}
`;

export const VOXELS_UPDATE = `// Voxels update: return an acceleration (m/s^2) for one particle.
// Visible: time, deltaTime, throttle, midi[16], particleIndex, particleSeed, particleColor.
vec3 update(vec3 position, vec3 velocity, float age, float lifetime, float time) {
    return vec3(0.0, 0.1, 0.0);
}
`;

export const TRAILS_UPDATE = `// Trails update: return an acceleration (m/s^2) for one head.
// Drag and turbulence are update-stage blocks of the effect graph; this is the live-editable part.
vec3 update(vec3 position, vec3 velocity, float age, float lifetime, float time) {
    return vec3(0.0);
}
`;

export const FIELD_AVOID_UPDATE = `// Avoid demo: fly toward the phone (+Z); AvoidDensity pushes around dense cells.
vec3 update(vec3 position, vec3 velocity, float age, float lifetime, float time) {
    return vec3(0.0, 0.0, 3.0);
}
`;

/** Each lane effect's display name and default `update` body (catalogue order). */
export const LANE_EFFECT_DEFAULTS: Readonly<Record<LaneEffect, { name: string; update: string }>> =
  {
    pointcloud: { name: LANE_EFFECT_NAMES.pointcloud, update: POINT_CLOUD_UPDATE },
    voxels: { name: LANE_EFFECT_NAMES.voxels, update: VOXELS_UPDATE },
    trails: { name: LANE_EFFECT_NAMES.trails, update: TRAILS_UPDATE },
    pointcloudAvoid: { name: LANE_EFFECT_NAMES.pointcloudAvoid, update: FIELD_AVOID_UPDATE },
  };

const isLaneEffect = (e: string): e is LaneEffect =>
  (LANE_EFFECTS as readonly string[]).includes(e);

/** A lane's id, name and default `update` body (what the editor lists). Throws on an unknown effect. */
export function laneEffectInfo(entry: LaneConfigEntry): {
  id: string;
  name: string;
  update: string;
} {
  if (!isLaneEffect(entry.effect)) throw new Error(`unknown effect ${entry.effect}`);
  const d = LANE_EFFECT_DEFAULTS[entry.effect];
  return { id: entry.effect, name: d.name, update: d.update };
}

export type LaneConfigChecks = {
  /** Known effect ids (default: the catalogue's `LANE_EFFECTS`). */
  effects?: { has(effect: string): boolean };
  /** A renderer's per-entry validation; a throw is an error of that entry. */
  checkEntry?: (entry: LaneConfigEntry) => void;
};

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const CATALOGUE_EFFECTS: ReadonlySet<string> = new Set(LANE_EFFECTS);

/** Validate a lane config; unknown effects, duplicates, retired fields and bad shapes are errors. */
export function parseLaneConfig(
  v: unknown,
  checks: LaneConfigChecks = {},
): { ok: true; config: LaneConfig } | { ok: false; errors: string[] } {
  const effects = checks.effects ?? CATALOGUE_EFFECTS;
  const errors: string[] = [];
  if (isObj(v) && v['version'] === 1)
    return {
      ok: false,
      errors: [
        'lane config: version 1 is retired (throttleMidiSlot moved to the MIDI slot -> param targets, e.g. "vfx.pointcloud.throttle"); use { version: 2, lanes: [{ effect, params }] }',
      ],
    };
  if (!isObj(v) || v['version'] !== LANE_CONFIG_VERSION || !Array.isArray(v['lanes']))
    return { ok: false, errors: ['lane config: expected { version: 2, lanes: [...] }'] };
  const ids = new Set<string>();
  const lanes: LaneConfigEntry[] = [];
  v['lanes'].forEach((l: unknown, i) => {
    const where = `lanes[${i}]`;
    if (!isObj(l)) return errors.push(`${where}: expected an object`);
    const effect = l['effect'];
    if (typeof effect !== 'string' || !effects.has(effect))
      return errors.push(`${where}.effect: unknown effect ${JSON.stringify(effect)}`);
    if ('throttleMidiSlot' in l)
      return errors.push(`${where}.throttleMidiSlot: moved to the MIDI slot -> param targets`);
    if (ids.has(effect))
      return errors.push(`${where}.effect: ${effect} is already a lane (lane ids are effect ids)`);
    ids.add(effect);
    const params = l['params'] ?? {};
    if (!isObj(params) || !Object.values(params).every(isObj))
      return errors.push(`${where}.params: expected { node: { param: value } }`);
    const entry: LaneConfigEntry = { effect, params: params as LaneConfigEntry['params'] };
    try {
      checks.checkEntry?.(entry);
    } catch (e) {
      return errors.push(`${where}: ${e instanceof Error ? e.message : String(e)}`);
    }
    lanes.push(entry);
  });
  return errors.length > 0
    ? { ok: false, errors }
    : { ok: true, config: { version: LANE_CONFIG_VERSION, lanes } };
}
