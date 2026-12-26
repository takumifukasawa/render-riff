/**
 * M4S (plan f4-m4-materials.md S3, V4): the material record of one mesh instance or SDF object
 * (112 B, `MESH_MATERIAL_FLOATS` f32: `MeshMaterial` in mesh-pass.ts, render-graph `standard/sdf.ts`
 * and crates/shader-compiler `material.rs`): colour (linear, 1), emissive x its intensity + the bits
 * of the assigned built-in textures, roughness / metallic / uvScale, the 16 floats of the declared
 * params. And the warnings about entity values a material does not take. Pure.
 */
import { srgbToLinear } from '@render-riff/gpu-pass';
import {
  packMaterialParams,
  type DroppedMeshParam,
  type MaterialDeclaration,
  type MeshMaterialValues,
} from '@render-riff/scene';

export const MESH_MATERIAL_FLOATS = 28;
export const MESH_MATERIAL_BYTES = MESH_MATERIAL_FLOATS * 4;

/** The user floats inside a record (after colour, emissive, rm). */
const USER_OFFSET = 12;

export const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * Write the record of `v` to `out` at `o`; `declaration` = that of the shader which reads it,
 * `textureMask` = the bits of the built-in textures it has (`MaterialTextureSet.mask`; 0 for a
 * pipeline that reads no images). The shader takes a uvScale of 0 for "not set" (1), so a 0 is written as a number next to it.
 */
export function packMaterialRecord(
  out: Float32Array,
  o: number,
  v: MeshMaterialValues,
  declaration: MaterialDeclaration | null | undefined,
  textureMask = 0,
): void {
  for (let k = 0; k < 3; k++) {
    out[o + k] = srgbToLinear(clamp01(v.color[k]!));
    out[o + 4 + k] = v.emissive[k]! * v.emissiveIntensity;
  }
  out[o + 3] = 1;
  out[o + 7] = textureMask;
  out[o + 8] = v.roughness;
  out[o + 9] = v.metallic;
  out[o + 10] = v.uvScale[0] || 1e-6;
  out[o + 11] = v.uvScale[1] || 1e-6;
  packMaterialParams(declaration ?? null, v.user, out, o + USER_OFFSET);
}

/**
 * Say which values of `entity` are ignored, once each while it holds. `before` = the warnings of the
 * last build, `now` collects those of this one.
 */
export function warnDroppedParams(
  tag: string,
  entity: string,
  dropped: readonly DroppedMeshParam[],
  before: ReadonlySet<string>,
  now: Set<string>,
  log: Pick<Console, 'warn'>,
): void {
  for (const d of dropped) {
    const key = `${entity}\n${d.id}\n${d.reason}`;
    if (!before.has(key) && !now.has(key))
      log.warn(
        `[${tag}] entity ${entity}: the value ${d.id} = ${JSON.stringify(d.value)} is ignored: ${d.reason}`,
      );
    now.add(key);
  }
}
