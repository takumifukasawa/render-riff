/**
 * GPU layout of the field and its shared-buffer contracts (@render-riff/gpu-pass
 * SharedResourceRegistry). Quantities are separate shared buffers named `field.<quantity>`
 * over the same grid (`field.grid`): stage 3 has `density`; `velocity` (e.g. 3 x i32 fixed point
 * per cell) is added later as its own contract without touching the density readers.
 */
import {
  resolveTimelineUniforms,
  type SharedBufferLayout,
  type TimelineClock,
} from '@render-riff/gpu-pass';
import { FIELD_FIXED_SCALE, FIELD_MAX_ADD, FIELD_MAX_FIXED } from './fixed-point';
import type { FieldGrid } from './grid';

export interface FieldContract extends SharedBufferLayout {
  name: string;
}

/** `array<atomic<u32>>`, one fixed-point density per cell, cell index x-fastest. */
export const FIELD_DENSITY_CONTRACT: FieldContract = {
  name: 'field.density',
  elementBytes: 4,
  layout: 'u32 fixed-point density x256, cell x + dims.x * (y + dims.y * z)',
  version: 1,
  kind: 'storage',
};

/** `FieldGrid` uniform (FIELD_GRID_WGSL), 48 bytes. */
export const FIELD_GRID_CONTRACT: FieldContract = {
  name: 'field.grid',
  elementBytes: 48,
  layout: 'FieldGrid { originCell: vec4f, dims: vec4u, info: vec4f }',
  version: 1,
  kind: 'uniform',
};

/** Future quantities register here (one contract each). */
export const FIELD_QUANTITIES = [{ id: 'density', contract: FIELD_DENSITY_CONTRACT }] as const;

export const FIELD_GRID_BYTES = 48;

/**
 * Readers paste this (the VFX field blocks carry a copy; the contract version guards it).
 * info.x = 1 while the field is live (0 = readers must do nothing), info.y = 1 / cell,
 * info.z = fixed scale (256), info.w = max add per splat (4096).
 */
export const FIELD_GRID_WGSL = /* wgsl */ `
struct FieldGrid { originCell: vec4f, dims: vec4u, info: vec4f };
`;

export function writeFieldGrid(out: ArrayBuffer, g: FieldGrid, live: boolean): void {
  const f = new Float32Array(out, 0, 12);
  const u = new Uint32Array(out, 0, 12);
  f[0] = g.origin[0];
  f[1] = g.origin[1];
  f[2] = g.origin[2];
  f[3] = g.cell;
  u[4] = g.dims[0];
  u[5] = g.dims[1];
  u[6] = g.dims[2];
  u[7] = g.cells;
  f[8] = live ? 1 : 0;
  f[9] = 1 / g.cell;
  f[10] = FIELD_FIXED_SCALE;
  f[11] = FIELD_MAX_ADD;
}

/** Mirror of `fieldTemplateLayout()` (WASM); layout.test.ts compares. */
export const FIELD_UPDATE_LAYOUT = {
  updateFragmentId: 'fieldUpdate',
  workgroupSize: 64,
  bindGroup: 0,
  srcBinding: 0,
  dstBinding: 1,
  paramsBinding: 2,
  fixedScale: FIELD_FIXED_SCALE,
  maxFixed: FIELD_MAX_FIXED,
  midiLength: 16,
  params: {
    size: 128,
    fields: [
      { name: 'originCell', type: 'vec4', offset: 0, size: 16 },
      { name: 'dims', type: 'uvec4', offset: 16, size: 16 },
      { name: 'time', type: 'float', offset: 32, size: 4 },
      { name: 'deltaTime', type: 'float', offset: 36, size: 4 },
      { name: 'decay', type: 'float', offset: 40, size: 4 },
      { name: 'diffusion', type: 'float', offset: 44, size: 4 },
      { name: 'midiPacked', type: 'vec4[4]', offset: 48, size: 64 },
      { name: 'timelineTime', type: 'float', offset: 112, size: 4 },
      { name: 'timelineDeltaTime', type: 'float', offset: 116, size: 4 },
    ],
  },
} as const;

export interface FieldUpdateUniform {
  time: number;
  dt: number;
  decay: number;
  diffusion: number;
  midi?: ArrayLike<number> | null;
  /** Main director clock for this step (resolved by the caller); absent = time / dt. */
  timeline?: TimelineClock | null;
  /** Step `index` of `count` in the frame (splits the timeline dt); absent = whole frame. */
  timelineStep?: { index: number; count: number };
}

/** The template's `Params` (128 bytes). */
export function writeFieldUpdateParams(out: ArrayBuffer, g: FieldGrid, p: FieldUpdateUniform) {
  const f = new Float32Array(out, 0, 32);
  const u = new Uint32Array(out, 0, 32);
  f[0] = g.origin[0];
  f[1] = g.origin[1];
  f[2] = g.origin[2];
  f[3] = g.cell;
  u[4] = g.dims[0];
  u[5] = g.dims[1];
  u[6] = g.dims[2];
  u[7] = g.cells;
  f[8] = p.time;
  f[9] = p.dt;
  f[10] = p.decay;
  f[11] = p.diffusion;
  for (let k = 0; k < 16; k++) f[12 + k] = p.midi?.[k] ?? 0;
  const t = resolveTimelineUniforms({ time: p.time, dt: p.dt }, p.timeline, p.timelineStep);
  f[28] = t.timelineTime;
  f[29] = t.timelineDeltaTime;
}

export const FIELD_UPDATE_PARAMS_BYTES = FIELD_UPDATE_LAYOUT.params.size;
