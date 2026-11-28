/**
 * The scene's `light` entities as the deferred lighting's light list (T414, decision 0011 #19).
 * Pure (no GPU): render-graph `standard/lights.ts` packs the records, the lighting pass uploads
 * them when the list's version changes.
 *
 * Per light entity of both layers (authored, then runtime; `enabled: false` is not a light
 * field: removing / not adding the component turns a light off):
 * - colour: `light.color` is sRGB-authored (a colour picker value, like `mesh.color`), linearised;
 * - intensity: literal, or `{ param }` resolved through `resolve(id)` every frame (unresolved =
 *   1); colour x intensity = irradiance at normal incidence (no x PI, decision 0012);
 * - directional: the light travels along the entity's local -Z axis, so the vector TO the light
 *   is the world matrix's +Z column (normalised);
 * - point: the world matrix's translation; inverse-square falloff, no range window (0).
 * - T415: a directional light's `castShadows` (absent = true); the FIRST one with it on (authored
 *   layer first) is the shadow map's light.
 * Repacked when the mirror's `revision` changes, and every frame while an intensity is a param
 * reference (params move without a scene revision).
 */
import { srgbToLinear } from '@render-riff/gpu-pass';
import {
  createLightList,
  setLights,
  type LightList,
  type LightRecord,
} from '@render-riff/render-graph/standard';
import { findByComponent, worldMatrices, type Scene } from '@render-riff/scene';
import type { MeshSceneSource } from './mesh-instances';

export type SceneLights = {
  readonly list: LightList;
  /** Revision the list was built from (-1 never, -2 no source). */
  revision: number;
  /** Some intensity is a param reference: rebuild every frame. */
  animated: boolean;
  rebuilds: number;
};

export function createSceneLights(): SceneLights {
  return { list: createLightList(), revision: -1, animated: false, rebuilds: 0 };
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

function layerLights(
  scene: Scene,
  resolve: (id: string) => number | undefined,
  out: LightRecord[],
): boolean {
  const lights = findByComponent(scene, 'light');
  if (lights.length === 0) return false;
  const world = worldMatrices(scene);
  let animated = false;
  for (const { entity, component } of lights) {
    const w = world.get(entity.id);
    if (!w) continue;
    const i = component.intensity;
    let intensity: number;
    if (typeof i === 'number') intensity = i;
    else {
      animated = true;
      intensity = resolve(i.param) ?? 1;
    }
    const c = component.color;
    const color = [
      srgbToLinear(clamp01(c[0])),
      srgbToLinear(clamp01(c[1])),
      srgbToLinear(clamp01(c[2])),
    ] as const;
    if (component.kind === 'point') {
      out.push({ kind: 'point', color, intensity, position: [w[12]!, w[13]!, w[14]!] });
    } else {
      out.push({
        kind: 'directional',
        color,
        intensity,
        direction: [w[8]!, w[9]!, w[10]!],
        // T415: absent = on; the first such light gets the shadow map (LightList.shadow)
        castShadows: component.castShadows !== false,
      });
    }
  }
  return animated;
}

/** The light records of `src` (both layers, authored first). */
export function sceneLightRecords(
  src: MeshSceneSource,
  resolve: (id: string) => number | undefined = () => undefined,
): { lights: LightRecord[]; animated: boolean } {
  const lights: LightRecord[] = [];
  const a = layerLights(src.scene, resolve, lights);
  const b = layerLights(src.runtime, resolve, lights);
  return { lights, animated: a || b };
}

/** Repack when needed. True = rebuilt. */
export function syncSceneLights(
  s: SceneLights,
  src: MeshSceneSource | null,
  resolve?: (id: string) => number | undefined,
): boolean {
  if (!src) {
    if (s.revision === -2) return false;
    setLights(s.list, []);
    s.revision = -2;
    s.animated = false;
    s.rebuilds++;
    return true;
  }
  if (src.revision === s.revision && !s.animated) return false;
  const r = sceneLightRecords(src, resolve);
  setLights(s.list, r.lights);
  s.revision = src.revision;
  s.animated = r.animated;
  s.rebuilds++;
  return true;
}
