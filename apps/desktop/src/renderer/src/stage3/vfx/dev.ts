/**
 * Dev hooks for the VFX lanes (build-time flags, shared/build-flags.ts; stripped from production
 * builds):
 * - VITE_VFX_POINTCLOUD_ON=1: lane 0 (PointCloud) starts at Throttle 1 instead of 0.
 * - VITE_VFX_VOXELS_ON=1: the Voxels lane (lane 1) starts at Throttle 1 instead of 0.
 * - VITE_VFX_DEV_EDIT_MS=N: N ms after the view opened, apply DEV_EDIT_UPDATE to PointCloud and
 *   log `[vfx-dev]` mean velocity of the alive particles before and after (live-edit evidence).
 * - window.__renderRiffVfx (installed when either flag or the test hooks are on):
 *   { lanes(), stats(), setThrottle(id, v), source(id), apply(id, glsl), diagnostics(id),
 *     sampleMotion(id) }. Editor switching between lanes is T309.
 */
import type { AppVfxLayer as VfxLayer } from './vfx-layer';

export const VFX_POINTCLOUD_ON = import.meta.env['VITE_VFX_POINTCLOUD_ON'] === '1';
export const VFX_VOXELS_ON = import.meta.env['VITE_VFX_VOXELS_ON'] === '1';
export const VFX_DEV_EDIT_MS = Number(import.meta.env['VITE_VFX_DEV_EDIT_MS'] ?? 0);
const TEST_HOOKS =
  import.meta.env['VITE_RENDER_RIFF_TEST_HOOKS'] === '1' ||
  import.meta.env['VITE_RENDER_RIFF_SELFTEST'] === '1';
/** Initial Throttle per lane index: [PointCloud, Voxels]. */
export const VFX_INITIAL_THROTTLE: readonly number[] = [
  VFX_POINTCLOUD_ON ? 1 : 0,
  VFX_VOXELS_ON ? 1 : 0,
];
export const VFX_DEV_HOOK = VFX_POINTCLOUD_ON || VFX_VOXELS_ON || VFX_DEV_EDIT_MS > 0 || TEST_HOOKS;

/** Rising, swirling update used by the dev edit (visibly different from the default). */
export const DEV_EDIT_UPDATE = `// dev edit: rise + swirl
vec3 update(vec3 position, vec3 velocity, float age, float lifetime, float time) {
    vec3 swirl = vec3(-position.z, 0.0, position.x) * 3.0;
    return vec3(0.0, 6.0, 0.0) + swirl;
}
`;

export interface VfxDevHook {
  lanes(): string[];
  stats(): ReturnType<VfxLayer['stats']>;
  setThrottle(id: string, v: number): void;
  source(id: string): string;
  apply(id: string, glsl: string): ReturnType<VfxLayer['applyUpdate']>;
  diagnostics(id: string): ReturnType<VfxLayer['diagnostics']>;
  sampleMotion(id: string): ReturnType<VfxLayer['sampleMotion']>;
}

declare global {
  interface Window {
    __renderRiffVfx?: VfxDevHook;
  }
}

export function installVfxDevHook(layer: VfxLayer): () => void {
  if (!VFX_DEV_HOOK) return () => {};
  window.__renderRiffVfx = {
    lanes: () => layer.laneIds(),
    stats: () => layer.stats(),
    setThrottle: (id, v) => layer.setThrottle(id, v),
    source: (id) => layer.updateSource(id),
    apply: (id, glsl) => layer.applyUpdate(id, glsl),
    diagnostics: (id) => layer.diagnostics(id),
    sampleMotion: (id) => layer.sampleMotion(id),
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

const fmt = (m: Awaited<ReturnType<VfxLayer['sampleMotion']>>) =>
  m
    ? `alive=${m.alive} meanVel=(${m.meanVelocity.map((v) => v.toFixed(4)).join(', ')}) meanSpeed=${m.meanSpeed.toFixed(4)}`
    : 'no gpu';

async function devEdit(layer: VfxLayer): Promise<void> {
  const id = layer.laneIds()[0];
  if (!id) return;
  console.info(`[vfx-dev] before edit: ${fmt(await layer.sampleMotion(id))}`);
  const r = await layer.applyUpdate(id, DEV_EDIT_UPDATE);
  console.info(
    `[vfx-dev] applied edit rev ${r?.revision ?? '-'} status=${r?.status ?? 'no compiler'} diagnostics=${r?.diagnostics?.length ?? 0}`,
  );
  for (const d of r?.diagnostics ?? [])
    console.info(`[vfx-dev] diagnostic: ${d.stage}: ${d.message}`);
  await new Promise((res) => setTimeout(res, 500));
  console.info(`[vfx-dev] after edit: ${fmt(await layer.sampleMotion(id))}`);
}
