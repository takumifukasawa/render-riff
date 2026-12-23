/**
 * Dev hooks for the VFX lanes (build-time flags, shared/build-flags.ts; stripped from production
 * builds):
 * - the per-effect "on" flags (POINTCLOUD, VOXELS, TRAILS, POINTCLOUDAVOID: one per built-in effect, see VFX_ON): that
 *   effect's lane starts at Throttle 1 instead of 0.
 * - VITE_VFX_FREE_ON=1: the free-particles lanes start at Throttle 1 instead of 0.
 * - window.__renderRiffVfx (installed when any flag or the test hooks are on):
 *   { lanes(), stats(), setThrottle(id, v), setParam(id, param, v), effect(id), rebuild(id, def),
 *     probe(id), sampleMotion(id), sampleParticles(id, max), revision(id) }. G2a: the live `update` edit (source / apply /
 *   diagnostics, the dev edit timer flag) is gone with the update kernel; an effect edit is a rebuild.
 */
import type { AppVfxLayer as VfxLayer } from './vfx-layer';
import { editorLaneEffects } from './vfx-layer';
import { setParamAny } from '@render-riff/params';
import {
  FREE_PARTICLES_EFFECT_ID,
  laneIdsVfxLayer,
  statsVfxLayer,
  setThrottleVfxLayer,
  paramsVfxLayer,
  rebuildLaneVfxLayer,
  rebuildStateVfxLayer,
  laneDefVfxLayer,
  type EffectDef,
  sampleMotionVfxLayer,
  sampleParticlesVfxLayer,
} from '@render-riff/vfx';

export const VFX_FREE_ON = import.meta.env['VITE_VFX_FREE_ON'] === '1';
/**
 * Dev "on" flag per effect id. Literal `import.meta.env[...]` reads (Vite replaces them
 * statically); a new effect adds one line here and its name to BUILD_TIME_FLAGS (checked by a
 * test against the effect registry).
 */
export const VFX_ON: Readonly<Record<string, boolean>> = {
  pointcloud: import.meta.env['VITE_VFX_POINTCLOUD_ON'] === '1',
  voxels: import.meta.env['VITE_VFX_VOXELS_ON'] === '1',
  trails: import.meta.env['VITE_VFX_TRAILS_ON'] === '1',
  pointcloudAvoid: import.meta.env['VITE_VFX_POINTCLOUDAVOID_ON'] === '1',
};
export const VFX_ANY_ON = Object.values(VFX_ON).some(Boolean);
const TEST_HOOKS =
  import.meta.env.VITE_RENDER_RIFF_TEST_HOOKS === '1' ||
  import.meta.env.VITE_RENDER_RIFF_SELFTEST === '1';
/** Initial Throttle by effect id (G1d: every lane that runs the effect; dev flags). */
export const VFX_INITIAL_THROTTLE: Readonly<Record<string, number>> = Object.fromEntries(
  editorLaneEffects().lanes.map((l) => [l.effect, VFX_ON[l.effect] ? 1 : 0]),
);
/** The Throttle a lane of effect `effectId` starts at under the dev flags (0 = its own value). */
export const initialLaneThrottle = (effectId: string): number =>
  effectId === FREE_PARTICLES_EFFECT_ID
    ? Number(VFX_FREE_ON)
    : (VFX_INITIAL_THROTTLE[effectId] ?? 0);
/**
 * R413 (review 4b A5): a build that can install the dev hook at all. Static (Vite replaces both
 * reads), so a production build drops the hook code; the dev flags only act under the dev server.
 */
const HOOK_BUILD = import.meta.env.DEV || TEST_HOOKS;
export const VFX_DEV_HOOK = VFX_ANY_ON || VFX_FREE_ON || TEST_HOOKS;

export interface VfxDevHook {
  lanes(): string[];
  stats(): ReturnType<typeof statsVfxLayer>;
  setThrottle(id: string, v: number): void;
  /** Set a node param of a lane's ParamSet (`<node>.<param>`, e.g. `out.emissive`). */
  setParam(id: string, param: string, value: number): void;
  /** The effect definition lane `id` runs now. */
  effect(id: string): EffectDef;
  /** Rebuild lane `id` on `def` (built-in modules only; the particles are kept). */
  rebuild(id: string, def: EffectDef): ReturnType<typeof rebuildLaneVfxLayer>;
  /** G2a: the revision lane `id` runs (grows with every rebuild that swapped in; null: none yet). */
  revision(id: string): number | null;
  /** VX3b: the lane runs the value table's kernels now, and the probe copies recorded so far. */
  probe(id: string): { on: boolean; copies: number } | null;
  sampleMotion(id: string): ReturnType<typeof sampleMotionVfxLayer>;
  /** Up to `max` alive particles (position in the entity's local space, velocity, age, lifetime, seed); T311 e2e. */
  sampleParticles(id: string, max?: number): ReturnType<typeof sampleParticlesVfxLayer>;
}

declare global {
  interface Window {
    __renderRiffVfx?: VfxDevHook;
  }
}

export function installVfxDevHook(layer: VfxLayer): () => void {
  if (!HOOK_BUILD || !VFX_DEV_HOOK) return () => {};
  window.__renderRiffVfx = {
    lanes: () => laneIdsVfxLayer(layer),
    stats: () => statsVfxLayer(layer),
    setThrottle: (id, v) => setThrottleVfxLayer(layer, id, v),
    setParam: (id, param, value) => setParamAny(paramsVfxLayer(layer, id), param, value),
    effect: (id) => laneDefVfxLayer(layer, id),
    rebuild: (id, def) => rebuildLaneVfxLayer(layer, id, def),
    revision: (id) => rebuildStateVfxLayer(layer, id).revision,
    probe: (id) => {
      const g = layer.lanes.find((l) => l.ctl.id === id)?.gpu;
      return g ? { on: g.probe !== null, copies: g.probeCopies } : null;
    },
    sampleMotion: (id) => sampleMotionVfxLayer(layer, id),
    sampleParticles: (id, max) => sampleParticlesVfxLayer(layer, id, max),
  };
  return () => {
    delete window.__renderRiffVfx;
  };
}
