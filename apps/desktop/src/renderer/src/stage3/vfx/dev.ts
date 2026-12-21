/**
 * Dev hooks for the VFX lanes (build-time flags, shared/build-flags.ts; stripped from production
 * builds):
 * - the per-effect "on" flags (POINTCLOUD, VOXELS, TRAILS, POINTCLOUDAVOID: one per built-in effect, see VFX_ON): that
 *   effect's lane starts at Throttle 1 instead of 0.
 * - VITE_VFX_FREE_ON=1: the free-particles lane (stage 1's 1M particles) is drawn in the stage-3
 *   view at Throttle 1 instead of 0.
 * - VITE_VFX_DEV_EDIT_MS=N: N ms after the view opened, apply DEV_EDIT_UPDATE to PointCloud and
 *   log `[vfx-dev]` mean velocity of the alive particles before and after (live-edit evidence).
 * - window.__renderRiffVfx (installed when any flag or the test hooks are on):
 *   { lanes(), stats(), setThrottle(id, v), setParam(id, param, v), source(id), apply(id, glsl), diagnostics(id),
 *     sampleMotion(id) }. Editor switching between lanes is T309.
 */
import type { AppVfxLayer as VfxLayer } from './vfx-layer';
import { editorLaneEffects } from './vfx-layer';
import { setParamAny } from '@render-riff/params';
import {
  laneIdsVfxLayer,
  statsVfxLayer,
  setThrottleVfxLayer,
  paramsVfxLayer,
  updateSourceVfxLayer,
  applyUpdateVfxLayer,
  diagnosticsVfxLayer,
  sampleMotionVfxLayer,
  sampleParticlesVfxLayer,
} from '@render-riff/vfx';

export const VFX_FREE_ON = import.meta.env['VITE_VFX_FREE_ON'] === '1';
export const VFX_DEV_EDIT_MS = Number(import.meta.env['VITE_VFX_DEV_EDIT_MS'] ?? 0);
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
/**
 * R413 (review 4b A5): a build that can install the dev hook at all. Static (Vite replaces both
 * reads), so a production build drops the hook code; the dev flags only act under the dev server.
 */
const HOOK_BUILD = import.meta.env.DEV || TEST_HOOKS;
export const VFX_DEV_HOOK = VFX_ANY_ON || VFX_FREE_ON || VFX_DEV_EDIT_MS > 0 || TEST_HOOKS;

/** Rising, swirling update used by the dev edit (visibly different from the default). */
export const DEV_EDIT_UPDATE = `// dev edit: rise + swirl
vec3 update(vec3 position, vec3 velocity, float age, float lifetime, float time) {
    vec3 swirl = vec3(-position.z, 0.0, position.x) * 3.0;
    return vec3(0.0, 6.0, 0.0) + swirl;
}
`;

export interface VfxDevHook {
  lanes(): string[];
  stats(): ReturnType<typeof statsVfxLayer>;
  setThrottle(id: string, v: number): void;
  /** Set a node param of a lane's ParamSet (`<node>.<param>`, e.g. `out.emissive`). */
  setParam(id: string, param: string, value: number): void;
  source(id: string): string;
  apply(id: string, glsl: string): ReturnType<typeof applyUpdateVfxLayer>;
  diagnostics(id: string): ReturnType<typeof diagnosticsVfxLayer>;
  sampleMotion(id: string): ReturnType<typeof sampleMotionVfxLayer>;
  /** Up to `max` alive particles (world position, velocity, age, lifetime, seed); T311 e2e. */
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
    source: (id) => updateSourceVfxLayer(layer, id),
    apply: (id, glsl) => applyUpdateVfxLayer(layer, id, glsl),
    diagnostics: (id) => diagnosticsVfxLayer(layer, id),
    sampleMotion: (id) => sampleMotionVfxLayer(layer, id),
    sampleParticles: (id, max) => sampleParticlesVfxLayer(layer, id, max),
  };
  let timer: ReturnType<typeof setTimeout> | null = null;
  if (VFX_DEV_EDIT_MS > 0) {
    timer = setTimeout(() => void devEdit(layer), VFX_DEV_EDIT_MS);
  }
  return () => {
    if (timer) clearTimeout(timer);
    delete window.__renderRiffVfx;
  };
}

const fmt = (m: Awaited<ReturnType<typeof sampleMotionVfxLayer>>) =>
  m
    ? `alive=${m.alive} meanVel=(${m.meanVelocity.map((v) => v.toFixed(4)).join(', ')}) meanSpeed=${m.meanSpeed.toFixed(4)}`
    : 'no gpu';

async function devEdit(layer: VfxLayer): Promise<void> {
  const id = laneIdsVfxLayer(layer)[0];
  if (!id) return;
  console.info(`[vfx-dev] before edit: ${fmt(await sampleMotionVfxLayer(layer, id))}`);
  const r = await applyUpdateVfxLayer(layer, id, DEV_EDIT_UPDATE);
  console.info(
    `[vfx-dev] applied edit rev ${r?.revision ?? '-'} status=${r?.status ?? 'no compiler'} diagnostics=${r?.diagnostics?.length ?? 0}`,
  );
  for (const d of r?.diagnostics ?? [])
    console.info(`[vfx-dev] diagnostic: ${d.stage}: ${d.message}`);
  await new Promise((res) => setTimeout(res, 500));
  console.info(`[vfx-dev] after edit: ${fmt(await sampleMotionVfxLayer(layer, id))}`);
}
