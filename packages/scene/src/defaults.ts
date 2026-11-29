/**
 * The default scene of a new sketch folder (SC02, decision 0014 Q21): the systems that existed
 * before scenes (the stage-1 free particles drawn in the stage-3 views, the ground grid, the
 * capture source) as entities, so the first scene looks like the app did before and each system
 * can be switched off (or removed) like any entity. T414 adds one directional light (`sun`;
 * T415: it casts the shadow).
 */
import { SCENE_VERSION, type Entity, type Quat, type Scene, type Transform } from './types';

/**
 * The iPhone extension's capture-source actor type (apps/desktop `extensions/iphone`). Named here
 * as data only, for the default scene and the v1 migration (`captureSource` -> this type); the
 * core never imports the extension, and without it the entity is a Missing one.
 */
export const IPHONE_SOURCE_ACTOR = 'iphoneSource';

/** Ids of the default scene's entities. */
export const DEFAULT_ENTITY_IDS = {
  particles: 'particles',
  grid: 'grid',
  captureSource: 'capture-source',
  sun: 'sun',
} as const;

/** T414: the default directional light shines FROM this world direction (unnormalised). */
export const DEFAULT_SUN_FROM: readonly [number, number, number] = [0.4, 0.8, 0.3];
/** Irradiance of the default light: about PI, so a white surface facing it shows about 1. */
export const DEFAULT_SUN_INTENSITY = 3;

/** Rotation taking local +Z to unit `to` (a directional light travels along its local -Z). */
export function rotationFromZ(to: readonly [number, number, number]): Quat {
  const l = Math.hypot(to[0], to[1], to[2]);
  const t = [to[0] / l, to[1] / l, to[2] / l] as const;
  if (t[2] < -0.999999) return [0, 1, 0, 0];
  // axis = z x t, w = 1 + z . t, normalised (half-angle quaternion)
  const q: Quat = [-t[1], t[0], 0, 1 + t[2]];
  const n = Math.hypot(q[0], q[1], q[2], q[3]);
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}

/** The lane id of the stage-1 free particles (packages/vfx `free-particles`). */
export const FREE_PARTICLES_LANE = 'free-particles';

export function identityTransform(): Transform {
  return { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] };
}

export function defaultScene(): Scene {
  const entity = (id: string, name: string, actor: Entity['actor']): Entity => ({
    id,
    name,
    parent: null,
    transform: identityTransform(),
    actor,
    components: {},
  });
  return {
    version: SCENE_VERSION,
    entities: [
      entity(DEFAULT_ENTITY_IDS.particles, 'Particles', {
        type: 'particles',
        data: { lane: FREE_PARTICLES_LANE, enabled: true },
      }),
      entity(DEFAULT_ENTITY_IDS.grid, 'Grid', { type: 'grid', data: { enabled: true } }),
      entity(DEFAULT_ENTITY_IDS.captureSource, 'Capture Source', {
        type: IPHONE_SOURCE_ACTOR,
        data: { enabled: true },
      }),
      // T414: one directional light so the deferred-lit meshes look lit
      {
        ...entity(DEFAULT_ENTITY_IDS.sun, 'Directional Light', {
          type: 'light',
          sub: 'directional',
          data: {
            color: [1, 1, 1],
            intensity: DEFAULT_SUN_INTENSITY,
            castShadows: true, // T415: the directional shadow map
          },
        }),
        transform: { t: [0, 3, 0], r: rotationFromZ(DEFAULT_SUN_FROM), s: [1, 1, 1] },
      },
    ],
  };
}
