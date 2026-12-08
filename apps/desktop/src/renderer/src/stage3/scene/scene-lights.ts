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
 * - point: the world matrix's translation; inverse-square falloff; G402 `range` (m, Karis
 *   window, absent / 0 = none: files from before the field keep their look).
 * - A402 spot: position + the directional rule's axis (shines along local -Z), `range` (Karis
 *   window, 0 = none), `innerAngle` / `outerAngle` for the cone; `castShadows` is ignored (no spot
 *   shadows yet, the record never carries it).
 * - T415: a directional light's `castShadows` (absent = true); the FIRST one with it on (authored
 *   layer first) is the shadow map's light.
 * Repacked when the mirror's `revision` changes, and every frame while an intensity is a param
 * reference (params move without a scene revision).
 * R411: validation refuses bad light fields, but the packing does not trust it: a light whose
 * kind / colour / intensity cannot be read is skipped (one warning per entity), so one bad entity
 * cannot throw every frame and take the stage-3 tick down.
 */
import { srgbToLinear } from '@render-riff/gpu-pass';
import {
  createLightList,
  setLights,
  type LightList,
  type LightRecord,
} from '@render-riff/render-graph/standard';
import { componentEnabled, findByPrimary, worldMatrices, type Scene } from '@render-riff/scene';
import type { MeshSceneSource } from './mesh-instances';

export type SceneLights = {
  readonly list: LightList;
  /** Entity ids already warned about (a skipped, unreadable light). */
  readonly warned: Set<string>;
  /** Revision the list was built from (-1 never, -2 no source). */
  revision: number;
  /** Some intensity is a param reference: rebuild every frame. */
  animated: boolean;
  rebuilds: number;
};

export function createSceneLights(): SceneLights {
  return { list: createLightList(), warned: new Set(), revision: -1, animated: false, rebuilds: 0 };
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * Why the light fields cannot be packed, or null (the checks of the light type in
 * `@render-riff/scene` core.ts, kept here too). `sub` = the actor's sub-type.
 */
export function lightProblem(l: unknown, sub: string | undefined): string | null {
  if (typeof l !== 'object' || l === null) return 'light is not an object';
  const o = l as Record<string, unknown>;
  if (sub !== 'directional' && sub !== 'point' && sub !== 'spot')
    return 'light sub-type is not a kind';
  const c = o['color'];
  if (!Array.isArray(c) || c.length !== 3 || !c.every(finite))
    return 'light.color is not 3 numbers';
  const i = o['intensity'];
  const iOk =
    finite(i) ||
    (typeof i === 'object' && i !== null && typeof (i as { param?: unknown }).param === 'string');
  if (!iOk) return 'light.intensity is not a number or a param reference';
  if (sub === 'spot' && !(finite(o['range']) && finite(o['innerAngle']) && finite(o['outerAngle'])))
    return 'light.range / innerAngle / outerAngle are not numbers';
  if (sub === 'point' && o['range'] !== undefined && !(finite(o['range']) && o['range'] >= 0))
    return 'light.range is not a number >= 0';
  return null;
}

export type BadLight = (entityId: string, problem: string) => void;

function layerLights(
  scene: Scene,
  resolve: (id: string) => number | undefined,
  out: LightRecord[],
  bad: BadLight | undefined,
): boolean {
  const lights = findByPrimary(scene, 'light');
  if (lights.length === 0) return false;
  const world = worldMatrices(scene);
  let animated = false;
  for (const { entity, data: component, sub } of lights) {
    if (!componentEnabled(component)) continue; // V604: a Light switched off gives no light
    const w = world.get(entity.id);
    if (!w) continue;
    const problem = lightProblem(component, sub);
    if (problem) {
      bad?.(entity.id, problem);
      continue;
    }
    const i = component.intensity;
    let intensity: number;
    if (typeof i === 'number') intensity = i;
    else {
      animated = true;
      const r = resolve(i.param);
      intensity = finite(r) ? r : 1;
    }
    const c = component.color;
    const color = [
      srgbToLinear(clamp01(c[0])),
      srgbToLinear(clamp01(c[1])),
      srgbToLinear(clamp01(c[2])),
    ] as const;
    if (sub === 'spot') {
      out.push({
        kind: 'spot',
        color,
        intensity,
        position: [w[12]!, w[13]!, w[14]!],
        direction: [w[8]!, w[9]!, w[10]!],
        range: component.range!,
        innerAngle: component.innerAngle!,
        outerAngle: component.outerAngle!,
      });
    } else if (sub === 'point') {
      out.push({
        kind: 'point',
        color,
        intensity,
        position: [w[12]!, w[13]!, w[14]!],
        range: typeof component.range === 'number' ? component.range : 0,
      });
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
  bad?: BadLight,
): { lights: LightRecord[]; animated: boolean } {
  const lights: LightRecord[] = [];
  const a = layerLights(src.scene, resolve, lights, bad);
  const b = layerLights(src.runtime, resolve, lights, bad);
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
  const r = sceneLightRecords(src, resolve, (id, problem) => {
    if (s.warned.has(id)) return;
    s.warned.add(id);
    console.warn(`[scene] light ${id} skipped: ${problem}`);
  });
  setLights(s.list, r.lights);
  s.revision = src.revision;
  s.animated = r.animated;
  s.rebuilds++;
  return true;
}
