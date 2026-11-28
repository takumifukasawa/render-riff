/**
 * The light list of the deferred lighting (T414, decision 0011 #19: lights in a storage-buffer
 * array; tiled / clustered selection later when lights grow). Plain data: the host fills it from
 * its scene (apps/desktop `stage3/scene/scene-lights.ts`), the lighting pass uploads it when
 * `version` changes.
 *
 * GPU record (`LIGHT_WGSL` `Light`, 48 B, std430):
 *   colorKind  = linear rgb x intensity (irradiance at normal incidence, no x PI), kind (0 / 1)
 *   dirRange   = directional: unit vector from the surface TO the light; point: unused; w = range
 *   position   = point: world position; w unused
 */

export type LightKind = 'directional' | 'point';

export interface LightRecord {
  kind: LightKind;
  /** Linear rgb. */
  color: readonly [number, number, number];
  intensity: number;
  /** Directional: unit vector TO the light (world). */
  direction?: readonly [number, number, number];
  /** Point: world position. */
  position?: readonly [number, number, number];
  /** Point: falloff window radius in metres (0 = inverse square only). */
  range?: number;
  /**
   * T415: directional only: this light may cast the shadow map's shadow. The FIRST directional
   * record with it set becomes `LightList.shadow` (one directional map; CSM later).
   */
  castShadows?: boolean;
}

export const LIGHT_FLOATS = 12;
export const LIGHT_BYTES = LIGHT_FLOATS * 4;
export const LIGHT_KIND_DIRECTIONAL = 0;
export const LIGHT_KIND_POINT = 1;

export const LIGHT_WGSL = /* wgsl */ `
struct Light {
  colorKind: vec4f,
  dirRange: vec4f,
  position: vec4f,
};
const LIGHT_KIND_DIRECTIONAL: f32 = ${LIGHT_KIND_DIRECTIONAL}.0;
const LIGHT_KIND_POINT: f32 = ${LIGHT_KIND_POINT}.0;
`;

export type LightList = {
  /** Packed records (the first `count` are valid). */
  data: Float32Array<ArrayBuffer>;
  count: number;
  /** Bumped on every `setLights` (the GPU side re-uploads). */
  version: number;
  /** T415: index of the shadow-casting directional light (-1 = none). */
  shadow: number;
};

export function createLightList(capacity = 4): LightList {
  return {
    data: new Float32Array(Math.max(1, capacity) * LIGHT_FLOATS),
    count: 0,
    version: 0,
    shadow: -1,
  };
}

const finiteOr = (v: number, d: number) => (Number.isFinite(v) ? v : d);

/**
 * Pack `lights` (non-finite values are replaced; negative intensity counts as 0); `shadow` = the
 * first directional light with `castShadows`.
 */
export function setLights(list: LightList, lights: readonly LightRecord[]): void {
  const need = lights.length * LIGHT_FLOATS;
  if (list.data.length < need) {
    let len = list.data.length;
    while (len < need) len *= 2;
    list.data = new Float32Array(len);
  }
  list.data.fill(0, 0, need);
  lights.forEach((l, i) => {
    const o = i * LIGHT_FLOATS;
    const k = Math.max(0, finiteOr(l.intensity, 0));
    for (let c = 0; c < 3; c++) list.data[o + c] = Math.max(0, finiteOr(l.color[c]!, 0)) * k;
    list.data[o + 3] = l.kind === 'point' ? LIGHT_KIND_POINT : LIGHT_KIND_DIRECTIONAL;
    const d = l.direction ?? [0, 1, 0];
    const len = Math.hypot(d[0], d[1], d[2]) || 1;
    for (let c = 0; c < 3; c++) list.data[o + 4 + c] = finiteOr(d[c]! / len, c === 1 ? 1 : 0);
    list.data[o + 7] = Math.max(0, finiteOr(l.range ?? 0, 0));
    const p = l.position ?? [0, 0, 0];
    for (let c = 0; c < 3; c++) list.data[o + 8 + c] = finiteOr(p[c]!, 0);
  });
  list.count = lights.length;
  list.shadow = lights.findIndex((l) => l.kind === 'directional' && l.castShadows === true);
  list.version++;
}
