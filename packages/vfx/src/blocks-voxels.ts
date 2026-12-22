/**
 * Blocks of the Voxels effect (T307): SetLifetimePow, SnapToGrid, SizeOverLife, OutputMesh.
 * Registered into the block registry by blocks.ts. See blocks.ts for the WGSL calling convention.
 */
import type { BlockDef } from './blocks';
import { VFX_CURVE_SAMPLES, curveParamNames } from './curve';
import { EMISSIVE_PARAM } from './emissive';
import { MESH_IDS, SNAP_WGSL } from './mesh';

const SET_LIFETIME_POW: BlockDef = {
  id: 'SetLifetimePow',
  stage: 'initialize',
  doc: 'Lifetime = mix(min, max, random^power) seconds; a high power makes most particles short-lived.',
  reads: [],
  writes: ['particle.velocity'],
  inputs: [],
  outputs: [],
  params: [
    {
      name: 'min',
      doc: 'Shortest lifetime.',
      unit: 's',
      type: 'float',
      default: 0,
      min: 0,
      max: 600,
    },
    {
      name: 'max',
      doc: 'Longest lifetime.',
      unit: 's',
      type: 'float',
      default: 0.4,
      min: 0,
      max: 600,
    },
    {
      name: 'power',
      doc: 'Exponent on the random number.',
      type: 'float',
      default: 1,
      min: 0.01,
      max: 64,
    },
  ],
  wgsl: /* wgsl */ `
fn blk_SetLifetimePow(pt: ptr<function, Particle>, ctx: ptr<function, Ctx>, lo: f32, hi: f32,
    power: f32) {
  (*pt).velocity.w = mix(lo, hi, pow(ctxRand(ctx), power));
}
`,
};

const SNAP_TO_GRID: BlockDef = {
  id: 'SnapToGrid',
  stage: 'initialize',
  doc:
    'Snaps the spawn position to the centre of its grid cell, (floor(p / cell) + 0.5) * cell ' +
    '(cell 0 = off). OutputMesh.snapCell re-snaps at draw time so drifting particles stay on the grid.',
  reads: ['particle.position'],
  writes: ['particle.position'],
  inputs: [],
  outputs: [],
  params: [
    {
      name: 'cell',
      doc: 'Grid cell edge (0 = off).',
      unit: 'm',
      type: 'float',
      default: 0.01,
      min: 0,
      max: 10,
    },
  ],
  wgsl: /* wgsl */ `${SNAP_WGSL}
fn blk_SnapToGrid(pt: ptr<function, Particle>, ctx: ptr<function, Ctx>, cell: f32) {
  (*pt).position = vec4f(vfxSnapToGrid((*pt).position.xyz, cell), (*pt).position.w);
}
`,
};

const CURVE_PARAMS = curveParamNames().map((name, i) => ({
  name,
  doc: `Curve sample ${i} (t = ${i} / ${VFX_CURVE_SAMPLES - 1}).`,
  unit: 'x',
  type: 'float' as const,
  default: 1,
  min: 0,
  max: 16,
}));

const SIZE_OVER_LIFE: BlockDef = {
  id: 'SizeOverLife',
  stage: 'update',
  doc:
    `Size = size x curve(age / lifetime): the curve is a ${VFX_CURVE_SAMPLES}-sample LUT ` +
    '(params k0..k7, t = i / 7, linear between samples; build it with curveParams()). ' +
    'Writes attrib.x every frame (absolute, so it does not compound).',
  reads: ['particle.position', 'particle.velocity'],
  writes: ['particle.attrib'],
  inputs: [],
  outputs: [],
  params: [
    {
      name: 'size',
      doc: 'Size at curve value 1.',
      unit: 'm',
      type: 'float',
      default: 0.01,
      min: 0,
      max: 10,
    },
    ...CURVE_PARAMS,
  ],
  wgsl: /* wgsl */ `
fn blk_SizeOverLife(pt: ptr<function, Particle>, ctx: ptr<function, Ctx>, size: f32,
    ${curveParamNames()
      .map((n) => `${n}: f32`)
      .join(', ')}) {
  let lut = array<f32, ${VFX_CURVE_SAMPLES}>(${curveParamNames().join(', ')});
  let t = clamp((*pt).position.w / max((*pt).velocity.w, 1.0e-6), 0.0, 1.0) * ${VFX_CURVE_SAMPLES - 1}.0;
  let i = u32(min(floor(t), ${VFX_CURVE_SAMPLES - 2}.0));
  (*pt).attrib.x = size * mix(lut[i], lut[i + 1u], t - f32(i));
}
`,
};

/** Output: codegen emits the vertex / fragment shader (mesh.ts `meshRenderShader`). */
const OUTPUT_MESH: BlockDef = {
  id: 'OutputMesh',
  stage: 'render',
  doc:
    'Opaque instanced mesh per particle (depth write + test): scale = attrib.x x sizeScale, ' +
    'colour = particle colour, placeholder Lambert (fixed key light + ambient). snapCell > 0 ' +
    'snaps the drawn centre to a grid. `mesh` picks a built-in mesh (cube).',
  reads: ['particle.position', 'particle.color', 'particle.attrib'],
  writes: [],
  inputs: [],
  outputs: [],
  params: [
    {
      name: 'mesh',
      doc: 'Built-in mesh.',
      type: 'enum',
      default: 'cube',
      options: MESH_IDS,
      codegen: true,
    },
    {
      name: 'sizeScale',
      doc: 'Multiplier on attrib.x (size).',
      unit: 'x',
      type: 'float',
      default: 1,
      min: 0,
      max: 100,
    },
    {
      name: 'snapCell',
      doc: 'Draw-time grid snap of the centre (0 = off).',
      unit: 'm',
      type: 'float',
      default: 0,
      min: 0,
      max: 10,
    },
    EMISSIVE_PARAM,
  ],
  wgsl: '',
};

export const VOXEL_BLOCKS: readonly BlockDef[] = [
  SET_LIFETIME_POW,
  SNAP_TO_GRID,
  SIZE_OVER_LIFE,
  OUTPUT_MESH,
];
