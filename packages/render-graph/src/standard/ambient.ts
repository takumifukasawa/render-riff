/**
 * Ambient (indirect) light of the deferred lighting behind a swappable interface (T414, decision
 * 0012: "the ambient term stays PaleGL's cube-mip IBL for now, behind a swappable interface (SH +
 * split-sum later)").
 *
 * An `AmbientProvider` contributes WGSL that declares its own bindings in `@group(1)` and defines
 *   fn ambientLight(n: vec3f, v: vec3f, diffuse: vec3f, f0: vec3f, roughness: f32) -> vec3f
 * (world normal, unit vector to the eye, diffuse colour, specular f0) plus the group-1 layout
 * entries and bind group. The lighting pass multiplies the result by its `ambient` setting.
 *
 * `createCubeMipAmbient` = the port of PaleGL's "fake IBL" (same author, MIT here, decision
 * 0012; `fRE_DirectSkyboxFakeIBL`): diffuse = diffuse colour x cube(n) at the last mip,
 * specular = mix(env x f0, env, Schlick(f0, NV)) with env = cube(reflect(-v, n)) at
 * lod = log2(roughness x 2^maxLod). Not energy-conserving (no split-sum LUT): a known limit. The
 * environment is a procedural sky gradient cube (zenith / horizon / ground, linear) built on the
 * CPU with box-filtered mips, until a real environment (capture / HDRI) exists. Plain functions.
 */

import { toHalf } from './lut';
import type { Rgb } from './post-math';

export interface AmbientProvider {
  readonly name: string;
  /** WGSL: group-1 bindings + `fn ambientLight(...)` (see the module comment). */
  readonly wgsl: string;
  layoutEntries(): GPUBindGroupLayoutEntry[];
  /** The group-1 bind group on `device` (per frame; cache inside). */
  bindGroup(device: GPUDevice, layout: GPUBindGroupLayout): GPUBindGroup;
  destroy(): void;
}

export interface SkyGradient {
  zenith: Rgb;
  horizon: Rgb;
  ground: Rgb;
}

export const DEFAULT_SKY: SkyGradient = {
  zenith: [0.32, 0.4, 0.55],
  horizon: [0.3, 0.3, 0.32],
  ground: [0.08, 0.075, 0.07],
};

/** The sky colour toward unit direction `d` (CPU; what the cube texels hold). */
export function skyColor(s: SkyGradient, d: Rgb): [number, number, number] {
  const y = d[1];
  const to = y >= 0 ? s.zenith : s.ground;
  const t = Math.sqrt(Math.min(1, Math.abs(y)));
  return [0, 1, 2].map((i) => s.horizon[i]! + (to[i]! - s.horizon[i]!) * t) as [
    number,
    number,
    number,
  ];
}

/** WebGPU cube face order +X, -X, +Y, -Y, +Z, -Z: direction of face texel (u, v in -1..1). */
export function cubeDir(face: number, u: number, v: number): [number, number, number] {
  let d: [number, number, number];
  switch (face) {
    case 0:
      d = [1, -v, -u];
      break;
    case 1:
      d = [-1, -v, u];
      break;
    case 2:
      d = [u, 1, v];
      break;
    case 3:
      d = [u, -1, -v];
      break;
    case 4:
      d = [u, -v, 1];
      break;
    default:
      d = [-u, -v, -1];
  }
  const l = Math.hypot(d[0], d[1], d[2]);
  return [d[0] / l, d[1] / l, d[2] / l];
}

/** Faces x mips of the sky cube, rgba (float), mip 0 = size x size, box-filtered down. */
export function skyCubeLevels(sky: SkyGradient, size: number): Float32Array[][] {
  const faces: Float32Array[][] = [];
  for (let f = 0; f < 6; f++) {
    const levels: Float32Array[] = [];
    const base = new Float32Array(size * size * 4);
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const c = skyColor(sky, cubeDir(f, ((x + 0.5) / size) * 2 - 1, ((y + 0.5) / size) * 2 - 1));
        base.set([c[0], c[1], c[2], 1], (y * size + x) * 4);
      }
    levels.push(base);
    for (let s = size >> 1; s >= 1; s >>= 1) {
      const prev = levels[levels.length - 1]!;
      const ps = s * 2;
      const next = new Float32Array(s * s * 4);
      for (let y = 0; y < s; y++)
        for (let x = 0; x < s; x++)
          for (let c = 0; c < 4; c++) {
            const at = (yy: number, xx: number) => prev[(yy * ps + xx) * 4 + c]!;
            next[(y * s + x) * 4 + c] =
              (at(2 * y, 2 * x) +
                at(2 * y, 2 * x + 1) +
                at(2 * y + 1, 2 * x) +
                at(2 * y + 1, 2 * x + 1)) /
              4;
          }
      levels.push(next);
    }
    faces.push(levels);
  }
  return faces;
}

export interface CubeMipAmbientOptions {
  /** Edge of mip 0 (power of two). Default 32. */
  size?: number;
  sky?: SkyGradient;
  /** Diffuse / specular strength (PaleGL's skybox diffuse / specular intensity). Default 1 / 1. */
  diffuse?: () => number;
  specular?: () => number;
}

const FRAGMENT = 2;

export function createCubeMipAmbient(o: CubeMipAmbientOptions = {}): AmbientProvider {
  const size = o.size ?? 32;
  const sky = o.sky ?? DEFAULT_SKY;
  const maxLod = Math.log2(size);
  let device: GPUDevice | null = null;
  let tex: GPUTexture | null = null;
  let sampler: GPUSampler | null = null;
  let params: GPUBuffer | null = null;
  let group: GPUBindGroup | null = null;
  let groupLayout: GPUBindGroupLayout | null = null;
  const pdata = new Float32Array(4);

  const ensure = (d: GPUDevice) => {
    if (device === d && tex) return;
    tex?.destroy();
    params?.destroy();
    device = d;
    group = null;
    tex = d.createTexture({
      label: 'ambient sky cube',
      size: [size, size, 6],
      format: 'rgba16float',
      mipLevelCount: maxLod + 1,
      dimension: '2d',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const levels = skyCubeLevels(sky, size);
    for (let f = 0; f < 6; f++)
      levels[f]!.forEach((data, mip) => {
        const s = size >> mip;
        const half = new Uint16Array(data.length);
        for (let i = 0; i < data.length; i++) half[i] = toHalf(data[i]!);
        d.queue.writeTexture(
          { texture: tex!, mipLevel: mip, origin: [0, 0, f] },
          half,
          { bytesPerRow: s * 8, rowsPerImage: s },
          [s, s, 1],
        );
      });
    sampler = d.createSampler({
      label: 'ambient sky cube',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
    });
    params = d.createBuffer({
      label: 'ambient params',
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
  };

  return {
    name: 'cube-mip',
    wgsl: /* wgsl */ `
struct AmbientParams { diffuse: f32, specular: f32, maxLod: f32, unused: f32 };
@group(1) @binding(0) var ambientCube: texture_cube<f32>;
@group(1) @binding(1) var ambientSmp: sampler;
@group(1) @binding(2) var<uniform> ambientParams: AmbientParams;
fn ambientLight(n: vec3f, v: vec3f, diffuse: vec3f, f0: vec3f, roughness: f32) -> vec3f {
  let p = ambientParams;
  let envDiffuse = textureSampleLevel(ambientCube, ambientSmp, n, p.maxLod).rgb;
  let r = reflect(-v, n);
  let lod = clamp(log2(max(roughness, 1e-3) * exp2(p.maxLod)), 0.0, p.maxLod);
  let env = textureSampleLevel(ambientCube, ambientSmp, r, lod).rgb * p.specular;
  let fresnel = f0 + (vec3f(1.0) - f0) * pow(1.0 - clamp(dot(v, n), 0.0, 1.0), 5.0);
  return diffuse * envDiffuse * p.diffuse + mix(env * f0, env, fresnel);
}
`,
    layoutEntries: () => [
      { binding: 0, visibility: FRAGMENT, texture: { sampleType: 'float', viewDimension: 'cube' } },
      { binding: 1, visibility: FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 2, visibility: FRAGMENT, buffer: { type: 'uniform' } },
    ],
    bindGroup(d, layout) {
      ensure(d);
      pdata[0] = o.diffuse?.() ?? 1;
      pdata[1] = o.specular?.() ?? 1;
      pdata[2] = maxLod;
      d.queue.writeBuffer(params!, 0, pdata);
      if (!group || groupLayout !== layout) {
        group = d.createBindGroup({
          label: 'ambient cube-mip',
          layout,
          entries: [
            { binding: 0, resource: tex!.createView({ dimension: 'cube' }) },
            { binding: 1, resource: sampler! },
            { binding: 2, resource: { buffer: params! } },
          ],
        });
        groupLayout = layout;
      }
      return group;
    },
    destroy() {
      tex?.destroy();
      params?.destroy();
      tex = null;
      params = null;
      group = null;
      device = null;
    },
  };
}
