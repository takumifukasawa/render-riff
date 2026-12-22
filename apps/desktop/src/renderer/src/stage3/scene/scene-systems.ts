/**
 * Which pre-scene systems the rendered scene turns on (SC02, decision 0014 Q21; A401 actors): the
 * free particles (a `particles` actor with lane `free-particles`), the ground grid (`grid`
 * actors) and the capture source (an actor whose registered type lists the `capture` system: the
 * iPhone extension's iPhone Source, found through the registry so this core module never names
 * the extension). A system draws while at least one actor of either layer is of its type without
 * `enabled: false`; none = not drawn (the entity IS the system). Missing actor types never count.
 *
 * Before the output has any scene (mirror `source` `none`: no editor snapshot, no last-good
 * scene) everything is on, as before scenes existed. Pure; recomputed only when the mirror's
 * `revision` changes.
 *
 * Wired today: presence + `enabled` of all three; the grid entity's world matrix places the grid
 * (one grid drawn per enabled entity). Not wired: the capture source's transform (the capture pose
 * is ARKit world) and the free particles' (they have their own `world.*` anchor params).
 *
 * The other `particles` entities are not a system: each runs a VFX lane of its own while it is
 * enabled (`vfx/scene-lanes.ts`), drawn at its world matrix (`vfx/lane-transforms.ts`).
 */
import {
  componentEnabled,
  FREE_PARTICLES_LANE,
  primaryData,
  primaryType,
  worldMatrices,
  type Mat4,
  type Scene,
  type SceneRegistry,
} from '@render-riff/scene';
import { appSceneRegistry } from '../../scene/app-registry';
import { roleTypeDef } from '../../scene/role-def';

export interface SceneSystemsSource {
  scene: Scene;
  runtime: Scene;
  revision: number;
  /** The scene's name (the mirror's; null / absent: none yet). */
  name?: string | null;
  /** RF02: the last editor batch applied (null / absent: none yet). */
  seq?: number | null;
  /** `none` = no scene received yet (everything on). */
  source: string;
}

export type SceneSystems = {
  /** Free particles drawn in the stage-3 views. */
  particles: boolean;
  /** Capture background + frustum gizmo + depth test points. */
  capture: boolean;
  /** World matrix of each enabled grid entity (empty = no grid). */
  grids: Mat4[];
  /** Revision computed from (-1: never). */
  revision: number;
};

const IDENTITY: Mat4 = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

export function createSceneSystems(): SceneSystems {
  return { particles: true, capture: true, grids: [IDENTITY], revision: -1 };
}

/** Recompute from `src` when its revision changed. True = recomputed. */
export function syncSceneSystems(
  s: SceneSystems,
  src: SceneSystemsSource | null,
  registry: SceneRegistry = appSceneRegistry,
): boolean {
  if (!src || src.source === 'none') {
    if (s.revision === -2) return false;
    s.particles = true;
    s.capture = true;
    s.grids = [IDENTITY];
    s.revision = -2;
    return true;
  }
  if (src.revision === s.revision) return false;
  let particles = false;
  let capture = false;
  const grids: Mat4[] = [];
  for (const layer of [src.scene, src.runtime]) {
    let world: Map<string, Mat4> | null = null;
    for (const e of layer.entities) {
      const type = primaryType(e);
      const data = primaryData(e);
      if (!data || !componentEnabled(data)) continue;
      if (type === 'particles' && data['lane'] === FREE_PARTICLES_LANE) particles = true;
      if (roleTypeDef(registry, e)?.systems?.includes('capture')) capture = true;
      if (type === 'grid') {
        world ??= worldMatrices(layer);
        const w = world.get(e.id);
        if (w) grids.push(w);
      }
    }
  }
  s.particles = particles;
  s.capture = capture;
  s.grids = grids;
  s.revision = src.revision;
  return true;
}
