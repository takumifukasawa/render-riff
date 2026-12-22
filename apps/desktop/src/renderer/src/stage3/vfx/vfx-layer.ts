/**
 * Thin app adapter for @render-riff/vfx: the lanes (G1d: one per scene entity). G2a: the user GLSL
 * is custom module files inside the effect (compiled over the compiler IPC by `vfx-docs.ts` and
 * handed over with the effect, `active-layer.ts`); there is no separate live `update` kernel.
 */
import type { SharedResourceRegistry } from '@render-riff/gpu-pass';
import {
  type VfxLayer,
  type VfxLaneStats as PackageLaneStats,
  type VfxLaneInstance,
  createVfxLayer,
  BUILTIN_EFFECTS,
} from '@render-riff/vfx';
import { LEGACY_VFX_LANES } from '@render-riff/scene';

export type AppVfxLayer = VfxLayer;
/**
 * A lane's HUD stats. `functions` (G-R2): the function ids of the custom module files of the
 * effect the lane runs (`vfxModule.<name>`; the output's effect documents know them, the editor's
 * HUD shows their compile errors on the lane's row). Absent = none known.
 */
export type VfxLaneStats = PackageLaneStats & { functions?: readonly string[] };

import { editorLaneEffects } from '../../../../shared/lane-config';

export { editorLaneEffects };

export interface AppVfxLayerOptions {
  /**
   * G1d: the lanes (one per scene entity that runs an effect; `scene-lanes.ts`). Default: the
   * four built-in lanes the app runs before a scene arrives, lane id = effect id.
   */
  instances?: readonly VfxLaneInstance[];
  initialThrottle?: readonly number[];
  log?: Pick<Console, 'info' | 'warn'>;
  /** The view's shared-buffer registry (T308: field blocks bind `field.*`). */
  shared?: SharedResourceRegistry;
  /** T414: deferred host: lit lanes (Voxels) draw into the G-buffer (`opaqueViewVfxLayer`). */
  deferred?: boolean;
  /** FR1: before a frame's lane steps (`VfxLayerOptions.beforeSteps`). */
  beforeSteps?: (layer: AppVfxLayer) => void;
}

export function createAppVfxLayer(o: AppVfxLayerOptions = {}): AppVfxLayer {
  return createVfxLayer({
    instances:
      o.instances ??
      LEGACY_VFX_LANES.map((l) => ({ id: l.lane, def: BUILTIN_EFFECTS.get(l.lane)! })),
    shared: o.shared,
    initialThrottle: o.initialThrottle,
    log: o.log,
    deferred: o.deferred ?? false,
    beforeSteps: o.beforeSteps,
  });
}
