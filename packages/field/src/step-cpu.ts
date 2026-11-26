/**
 * CPU mirror of one field update step: the `fieldUpdate` template's `main`
 * (crates/shader-compiler/src/field_template.rs) around the default fragment
 * (`DEFAULT_FIELD_UPDATE`, also the built-in WGSL in shaders.ts). For tests and as the
 * definition of the kernel:
 *
 *   mean = mean of the in-bounds 6-neighbours (decoded); c = decoded cell
 *   d    = mix(c, mean, 1 - exp(-diffusion * dt)) * exp(-decay * dt)
 *   out  = encode(clamp(d, 0, MAX))
 *
 * Blending toward the neighbour mean with a factor in [0, 1) is unconditionally stable and, in
 * the interior, conserves the total (each cell gives f * c / 6 to each neighbour); at the box
 * faces the mean is over fewer neighbours (a uniform field stays uniform, mass is not exactly
 * conserved there).
 */
import { decodeDensity, encodeDensity } from './fixed-point';
import type { Vec3 } from './grid';

export interface FieldStepParams {
  dt: number;
  /** 1/s: d *= exp(-decay * dt). */
  decay: number;
  /** 1/s: blend toward the neighbour mean by 1 - exp(-diffusion * dt). */
  diffusion: number;
}

export type FieldUpdateFn = (density: number, neighborMean: number, p: FieldStepParams) => number;

const f32 = Math.fround;

export const defaultFieldUpdate: FieldUpdateFn = (c, mean, p) => {
  const t = f32(1 - Math.exp(f32(-p.diffusion * p.dt)));
  const d = f32(c + f32(f32(mean - c) * t));
  return f32(d * f32(Math.exp(f32(-p.decay * p.dt))));
};

export function fieldStepCpu(
  src: Uint32Array,
  dims: Vec3,
  p: FieldStepParams,
  update: FieldUpdateFn = defaultFieldUpdate,
): Uint32Array {
  const [dx, dy, dz] = dims;
  const n = dx * dy * dz;
  if (src.length < n) throw new Error(`fieldStepCpu: ${src.length} cells < ${n}`);
  const out = new Uint32Array(n);
  const sy = dx;
  const sz = dx * dy;
  for (let i = 0; i < n; i++) {
    const x = i % dx;
    const y = Math.floor(i / dx) % dy;
    const z = Math.floor(i / sz);
    let sum = 0;
    let k = 0;
    const add = (j: number) => {
      sum = f32(sum + decodeDensity(src[j]!));
      k++;
    };
    if (x > 0) add(i - 1);
    if (x + 1 < dx) add(i + 1);
    if (y > 0) add(i - sy);
    if (y + 1 < dy) add(i + sy);
    if (z > 0) add(i - sz);
    if (z + 1 < dz) add(i + sz);
    const c = decodeDensity(src[i]!);
    const mean = k > 0 ? f32(sum / k) : c;
    out[i] = encodeDensity(update(c, mean, p));
  }
  return out;
}

export function totalDensity(cells: Uint32Array): number {
  let s = 0;
  for (const v of cells) s += decodeDensity(v);
  return s;
}
