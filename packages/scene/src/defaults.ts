/**
 * The default scene of a new sketch folder (SC02, decision 0014 Q21): the systems that existed
 * before scenes (the stage-1 free particles drawn in the stage-3 views, the ground grid, the
 * capture source) as entities, so the first scene looks like the app did before and each system
 * can be switched off (or removed) like any entity.
 */
import { SCENE_VERSION, type Entity, type Scene, type Transform } from './types';

/** Ids of the default scene's entities. */
export const DEFAULT_ENTITY_IDS = {
  particles: 'particles',
  grid: 'grid',
  captureSource: 'capture-source',
} as const;

/** The lane id of the stage-1 free particles (packages/vfx `free-particles`). */
export const FREE_PARTICLES_LANE = 'free-particles';

export function identityTransform(): Transform {
  return { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] };
}

export function defaultScene(): Scene {
  const entity = (id: string, name: string, components: Entity['components']): Entity => ({
    id,
    name,
    parent: null,
    transform: identityTransform(),
    components,
  });
  return {
    version: SCENE_VERSION,
    entities: [
      entity(DEFAULT_ENTITY_IDS.particles, 'Particles', {
        vfxLane: { lane: FREE_PARTICLES_LANE, enabled: true },
      }),
      entity(DEFAULT_ENTITY_IDS.grid, 'Grid', { grid: { enabled: true } }),
      entity(DEFAULT_ENTITY_IDS.captureSource, 'Capture Source', {
        captureSource: { enabled: true },
      }),
    ],
  };
}
