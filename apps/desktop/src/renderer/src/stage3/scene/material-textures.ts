/**
 * M4T (plan f4-m4-materials.md T3 - T6): the images a material is drawn with, as its passes take them:
 * a `MaterialTextureSet` (made by host/material-images.ts), the fields of the material record that
 * tell the shader of it, and bind group 3 of the textured templates (crates/shader-compiler README
 * "Material variants"). A slot without an image reads one white texel. Per device; made on first use,
 * so a scene without textures has none of it. Plain data + functions.
 */
import {
  MATERIAL_BUILTIN_TEXTURE_BINDING,
  MATERIAL_MAX_DECLARED_TEXTURES,
  MATERIAL_TEXTURE_SAMPLER_BINDING,
  MATERIAL_TEXTURE_SLOTS,
} from '@render-riff/render-graph/standard';

/** An image on the GPU. A file that changed is another one (`id`). */
export type TextureImage = {
  readonly id: number;
  readonly device: GPUDevice;
  readonly texture: GPUTexture;
  readonly view: GPUTextureView;
  /** Of all its mips. */
  readonly bytes: number;
};

/** The images of one material by slot (built-in, then declared). */
export type MaterialTextureSet = {
  readonly images: readonly (TextureImage | null)[];
  /** The bit of every built-in slot that has one. */
  readonly mask: number;
  /** Sets with the same images have the same key: their meshes share a draw. */
  readonly key: string;
};

export const TEXTURE_SLOT_COUNT = MATERIAL_TEXTURE_SLOTS.length + MATERIAL_MAX_DECLARED_TEXTURES;
/** The slots the built-in look applies: all but `normal` (M4N). */
const APPLIED_MASK = 0b1101;

/** The set of `images` (one per slot); null = there is none. */
export function textureSetOf(images: readonly (TextureImage | null)[]): MaterialTextureSet | null {
  if (images.every((x) => x === null)) return null;
  let mask = 0;
  for (let i = 0; i < MATERIAL_TEXTURE_SLOTS.length; i++) if (images[i]) mask |= 1 << i;
  return { images, mask, key: images.map((x) => x?.id ?? '').join() };
}

/** The built-in look needs its textured variant for `set`. */
export const drawsTextures = (set: MaterialTextureSet | null): boolean =>
  set !== null && (set.mask & APPLIED_MASK) !== 0;

/**
 * The texture fields of the material record at `at`: `emissive.w` = the mask, `rm.zw` = `uvScale`. The
 * shader takes a 0 there for "not set" (1), so a 0 is written as a number next to it.
 */
export function writeTextureFields(
  out: Float32Array,
  at: number,
  uvScale: readonly number[],
  set: MaterialTextureSet | null,
): void {
  out[at + 7] = set?.mask ?? 0;
  out[at + 10] = uvScale[0]! || 1e-6;
  out[at + 11] = uvScale[1]! || 1e-6;
}

type Shared = {
  layout: GPUBindGroupLayout;
  sampler: GPUSampler;
  white: GPUTextureView;
  /** Of no set: every slot is white. */
  none: GPUBindGroup | null;
  groups: WeakMap<MaterialTextureSet, GPUBindGroup>;
};

const FRAGMENT = 2;
const TEXTURE_BINDING_COPY_DST = 0x04 | 0x02;
const sharedByDevice = new WeakMap<GPUDevice, Shared>();

function shared(device: GPUDevice): Shared {
  let s = sharedByDevice.get(device);
  if (s) return s;
  const white = device.createTexture({
    label: 'material textures: none',
    size: [1, 1],
    format: 'rgba8unorm',
    usage: TEXTURE_BINDING_COPY_DST,
  });
  device.queue.writeTexture({ texture: white }, new Uint8Array(4).fill(255), {}, [1, 1]);
  s = {
    layout: device.createBindGroupLayout({
      label: 'material textures',
      entries: [
        {
          binding: MATERIAL_TEXTURE_SAMPLER_BINDING,
          visibility: FRAGMENT,
          sampler: { type: 'filtering' },
        },
        ...Array.from({ length: TEXTURE_SLOT_COUNT }, (_, i) => ({
          binding: MATERIAL_BUILTIN_TEXTURE_BINDING + i,
          visibility: FRAGMENT,
          texture: { sampleType: 'float' as const },
        })),
      ],
    }),
    sampler: device.createSampler({
      label: 'material textures',
      ...{ addressModeU: 'repeat', addressModeV: 'repeat' },
      ...{ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear' },
    }),
    white: white.createView(),
    none: null,
    groups: new WeakMap(),
  };
  sharedByDevice.set(device, s);
  return s;
}

export const materialTextureLayout = (device: GPUDevice): GPUBindGroupLayout =>
  shared(device).layout;

/** Bind group 3 for `set`. An image of another device (that one was lost) is white too. */
export function materialTextureGroup(
  device: GPUDevice,
  set: MaterialTextureSet | null,
): GPUBindGroup {
  const s = shared(device);
  const known = set === null ? s.none : s.groups.get(set);
  if (known) return known;
  const group = device.createBindGroup({
    label: 'material textures',
    layout: s.layout,
    entries: [
      { binding: MATERIAL_TEXTURE_SAMPLER_BINDING, resource: s.sampler },
      ...Array.from({ length: TEXTURE_SLOT_COUNT }, (_, i) => {
        const image = set?.images[i];
        return {
          binding: MATERIAL_BUILTIN_TEXTURE_BINDING + i,
          resource: image?.device === device ? image.view : s.white,
        };
      }),
    ],
  });
  if (set === null) s.none = group;
  else s.groups.set(set, group);
  return group;
}
