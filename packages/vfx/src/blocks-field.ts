/**
 * Update blocks that use the stage-3 3D grid field (decision 0009, `packages/field`) through
 * the shared-buffer contract (@render-riff/gpu-pass SharedResourceRegistry): the blocks declare
 * which shared buffers they bind and the layout they were written against; the lane registers
 * them as users (`vfx:<lane>`), so a field with another layout / version fails at registration,
 * never silently. This package does not import `packages/field`: the WGSL below is written
 * against `field.grid` v1 / `field.density` v1, and packages/field's tests compare these
 * contracts with its own declarations.
 *
 * Without a field (no registry, or no provider yet) the lane binds zeroed fallback buffers:
 * `fieldGrid.info.x == 0` and both blocks do nothing.
 */
import type { BlockDef, BlockSharedBinding } from './blocks';

export const FIELD_GRID_USE: BlockSharedBinding = {
  name: 'field.grid',
  elementBytes: 48,
  layout: 'FieldGrid { originCell: vec4f, dims: vec4u, info: vec4f }',
  version: 1,
  kind: 'uniform',
  access: 'read',
  variable: 'fieldGrid',
  wgslType: 'FieldGrid',
};

export const FIELD_DENSITY_USE: BlockSharedBinding = {
  name: 'field.density',
  elementBytes: 4,
  layout: 'u32 fixed-point density x256, cell x + dims.x * (y + dims.y * z)',
  version: 1,
  kind: 'storage',
  access: 'read-write',
  variable: 'fieldDensity',
  wgslType: 'array<atomic<u32>>',
};

/** Struct of `field.grid` v1 (packages/field layout.ts FIELD_GRID_WGSL) + shared helpers. */
const FIELD_PRELUDE = {
  key: 'field.v1',
  wgsl: /* wgsl */ `
struct FieldGrid { originCell: vec4f, dims: vec4u, info: vec4f };
`,
};

const FIELD_HELPERS = {
  key: 'field.v1.helpers',
  wgsl: /* wgsl */ `
fn vfxFieldCellOf(p: vec3f) -> i32 {
  let c = floor((p - fieldGrid.originCell.xyz) * fieldGrid.info.y);
  if (any(c < vec3f(0.0)) || any(c >= vec3f(fieldGrid.dims.xyz))) { return -1; }
  let u = vec3u(c);
  return i32(u.x + fieldGrid.dims.x * (u.y + fieldGrid.dims.y * u.z));
}
fn vfxFieldCell(c: vec3i) -> f32 {
  let d = vec3i(fieldGrid.dims.xyz);
  if (any(c < vec3i(0)) || any(c >= d)) { return 0.0; }
  let i = u32(c.x) + fieldGrid.dims.x * (u32(c.y) + fieldGrid.dims.y * u32(c.z));
  return f32(atomicLoad(&fieldDensity[i])) / fieldGrid.info.z;
}
// Trilinear density between cell centres (0 outside the box).
fn vfxFieldSample(p: vec3f) -> f32 {
  let q = (p - fieldGrid.originCell.xyz) * fieldGrid.info.y - 0.5;
  let b = floor(q);
  let f = q - b;
  let i = vec3i(b);
  let c00 = mix(vfxFieldCell(i), vfxFieldCell(i + vec3i(1, 0, 0)), f.x);
  let c10 = mix(vfxFieldCell(i + vec3i(0, 1, 0)), vfxFieldCell(i + vec3i(1, 1, 0)), f.x);
  let c01 = mix(vfxFieldCell(i + vec3i(0, 0, 1)), vfxFieldCell(i + vec3i(1, 0, 1)), f.x);
  let c11 = mix(vfxFieldCell(i + vec3i(0, 1, 1)), vfxFieldCell(i + vec3i(1, 1, 1)), f.x);
  return mix(mix(c00, c10, f.y), mix(c01, c11, f.y), f.z);
}
`,
};

export const SPLAT_DENSITY: BlockDef = {
  id: 'SplatDensity',
  stage: 'update',
  doc:
    'Adds weight x dt density (fixed point, atomicAdd) to the field cell under the particle ' +
    '(shared `field.density`). Outside the box or without a field: nothing.',
  reads: ['particle.position'],
  writes: [],
  inputs: [],
  outputs: [],
  params: [
    {
      name: 'weight',
      doc: 'Density added per second (0 = off).',
      unit: '1/s',
      type: 'float',
      default: 1,
      min: 0,
      max: 10000,
    },
  ],
  shared: [FIELD_GRID_USE, FIELD_DENSITY_USE],
  preludes: [FIELD_PRELUDE, FIELD_HELPERS],
  wgsl: /* wgsl */ `
fn blk_SplatDensity(pt: ptr<function, Particle>, ctx: ptr<function, Ctx>, weight: f32) {
  if (fieldGrid.info.x < 0.5) { return; }
  let c = vfxFieldCellOf((*pt).position.xyz);
  if (c < 0) { return; }
  let i = u32(c);
  let add = u32(min(max(weight * lane.dt, 0.0) * fieldGrid.info.z, fieldGrid.info.w) + 0.5);
  if (add == 0u) { return; }
  // Saturating add (packages/field fixed-point.ts): atomicAdd returns the value BEFORE the add;
  // a cell already above 2^31 gets its add undone (no check-then-act race window).
  let old = atomicAdd(&fieldDensity[i], add);
  if (old > 2147483648u) { atomicSub(&fieldDensity[i], add); }
}
`,
};

export const AVOID_DENSITY: BlockDef = {
  id: 'AvoidDensity',
  stage: 'update',
  doc:
    'Pushes the particle down the density gradient (central differences of the trilinear ' +
    'field, one cell apart): v += clamp(-grad * strength, maxAccel) * dt.',
  reads: ['particle.position', 'particle.velocity'],
  writes: ['particle.velocity'],
  inputs: [],
  outputs: [],
  params: [
    {
      name: 'strength',
      doc: 'Acceleration per unit of density gradient.',
      type: 'float',
      default: 1,
      min: 0,
      max: 1000,
    },
    {
      name: 'maxAccel',
      doc: 'Acceleration cap.',
      unit: 'm/s^2',
      type: 'float',
      default: 30,
      min: 0,
      max: 10000,
    },
  ],
  shared: [FIELD_GRID_USE, FIELD_DENSITY_USE],
  preludes: [FIELD_PRELUDE, FIELD_HELPERS],
  wgsl: /* wgsl */ `
fn blk_AvoidDensity(pt: ptr<function, Particle>, ctx: ptr<function, Ctx>, strength: f32,
    maxAccel: f32) {
  if (fieldGrid.info.x < 0.5) { return; }
  let p = (*pt).position.xyz;
  let h = fieldGrid.originCell.w;
  let ex = vec3f(h, 0.0, 0.0);
  let ey = vec3f(0.0, h, 0.0);
  let ez = vec3f(0.0, 0.0, h);
  let g = vec3f(vfxFieldSample(p + ex) - vfxFieldSample(p - ex),
                vfxFieldSample(p + ey) - vfxFieldSample(p - ey),
                vfxFieldSample(p + ez) - vfxFieldSample(p - ez)) / (2.0 * h);
  var a = -g * strength;
  let l = length(a);
  if (l > maxAccel && l > 0.0) { a = a * (maxAccel / l); }
  (*pt).velocity = vec4f((*pt).velocity.xyz + a * lane.dt, (*pt).velocity.w);
}
`,
};

export const FIELD_BLOCKS: readonly BlockDef[] = [SPLAT_DENSITY, AVOID_DENSITY];
