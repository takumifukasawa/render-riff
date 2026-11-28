/**
 * Which pre-scene systems the rendered scene turns on (SC02, decision 0014 Q21): the free
 * particles (`vfxLane` with lane `free-particles`), the ground grid (`grid`) and the capture
 * source (`captureSource`). A system draws while at least one entity of either layer carries its
 * component without `enabled: false`; no such entity = not drawn (the entity IS the system).
 *
 * Before the output has any scene (mirror `source` `none`: no editor snapshot, no last-good
 * scene) everything is on, as before scenes existed. Pure; recomputed only when the mirror's
 * `revision` changes.
 *
 * Wired today: presence + `enabled` of all three; the grid entity's world matrix places the grid
 * (one grid drawn per enabled entity). Not wired: the capture source's and the particles'
 * transforms (the capture pose is ARKit world; the particles have their own anchor params), and
 * the VfxLayer lanes (`pointcloud`, ...) are not gated by `vfxLane` entities yet.
 */
import {
  componentEnabled,
  FREE_PARTICLES_LANE,
  worldMatrices,
  type Mat4,
  type Scene,
} from '@render-riff/scene';

export interface SceneSystemsSource {
  scene: Scene;
  runtime: Scene;
  revision: number;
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
export function syncSceneSystems(s: SceneSystems, src: SceneSystemsSource | null): boolean {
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
      const c = e.components;
      if (c.vfxLane && c.vfxLane.lane === FREE_PARTICLES_LANE && componentEnabled(c.vfxLane))
        particles = true;
      if (c.captureSource && componentEnabled(c.captureSource)) capture = true;
      if (c.grid && componentEnabled(c.grid)) {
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
