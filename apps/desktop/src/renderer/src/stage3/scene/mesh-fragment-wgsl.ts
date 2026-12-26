/**
 * The built-in material of the scene meshes as WGSL (mesh-pass.ts): the instance's record as it is, and
 * (M4T) the variant that applies the built-in textures, as the compiler's textured `fragmentMaterial`
 * template does for a material with a GLSL file.
 */
import { GBUFFER_WGSL } from '@render-riff/gpu-pass';
import {
  FRAGMENT_ENTRY,
  MATERIAL_BUILTIN_TEXTURE_BINDING,
  MATERIAL_TEXTURE_GROUP,
  MATERIAL_TEXTURE_SAMPLER_BINDING,
  MATERIAL_TEXTURE_SLOTS,
  MATERIAL_UV_LOCATION,
} from '@render-riff/render-graph/standard';

const fragment = (o: { globals: string; inputs: string; values: string }): string => `
${GBUFFER_WGSL}
struct MeshMaterial {
  color: vec4f,    // linear, w = 1
  emissive: vec4f, // linear, w = the bits of the built-in textures it has
  rm: vec4f,       // x = roughness, y = metallic, zw = uvScale
  user: array<vec4f, 4>,
};
@group(2) @binding(0) var<storage, read> materials: array<MeshMaterial>;
${o.globals}@fragment fn ${FRAGMENT_ENTRY}(
  @location(0) world: vec3f, @location(1) n: vec3f, @location(2) color: vec3f,
  @location(3) object: vec3f, @location(4) clip: vec4f, @location(5) prevClip: vec4f,
  @location(6) @interpolate(flat) instance: u32,
${o.inputs}  @builtin(front_facing) front: bool,
) -> GBufferOut {
  let nn = normalize(select(-n, n, front));
  let m = materials[instance];
${o.values}  return gbufferLit(albedo, nn, roughness, metallic, m.emissive.rgb, gbufferVelocity(clip, prevClip));
}
`;

/**
 * The built-in material: the instance's record as it is. With the default values it equals what the
 * default `surface()` text compiles to (e2e compares them).
 */
export const MESH_FRAGMENT_WGSL = fragment({
  globals: '',
  inputs: '',
  values: `  let albedo = m.color.rgb;
  let roughness = m.rm.x;
  let metallic = m.rm.y;
`,
});

const texture = (slot: (typeof MATERIAL_TEXTURE_SLOTS)[number]) =>
  `@group(${MATERIAL_TEXTURE_GROUP}) @binding(${MATERIAL_BUILTIN_TEXTURE_BINDING + MATERIAL_TEXTURE_SLOTS.indexOf(slot)}) var ${slot}Tex: texture_2d<f32>;\n`;
const bit = (slot: (typeof MATERIAL_TEXTURE_SLOTS)[number]) =>
  `(mask & ${1 << MATERIAL_TEXTURE_SLOTS.indexOf(slot)}u) != 0u`;

/** The same with the color, roughness (G) and metallic (B) textures the record's mask names. */
export const MESH_TEXTURED_FRAGMENT_WGSL = fragment({
  globals: `@group(${MATERIAL_TEXTURE_GROUP}) @binding(${MATERIAL_TEXTURE_SAMPLER_BINDING}) var smp: sampler;
${texture('color')}${texture('roughness')}${texture('metallic')}`,
  inputs: `  @location(${MATERIAL_UV_LOCATION}) meshUv: vec2f,\n`,
  values: `  let uv = meshUv * m.rm.zw;
  let dx = dpdx(meshUv) * m.rm.zw;
  let dy = dpdy(meshUv) * m.rm.zw;
  let mask = u32(m.emissive.w + 0.5);
  var albedo = m.color.rgb;
  var roughness = m.rm.x;
  var metallic = m.rm.y;
  if (${bit('color')}) { albedo *= textureSampleGrad(colorTex, smp, uv, dx, dy).rgb; }
  if (${bit('roughness')}) { roughness *= textureSampleGrad(roughnessTex, smp, uv, dx, dy).g; }
  if (${bit('metallic')}) { metallic *= textureSampleGrad(metallicTex, smp, uv, dx, dy).b; }
`,
});
