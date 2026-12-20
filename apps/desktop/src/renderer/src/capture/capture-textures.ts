/**
 * GPU textures behind gpu-pass `CaptureTextures` (stage 3 and the GPU probes): one place that
 * fixes their formats and how they are viewed.
 *
 * Colour (decision 0011 #9, T405): the decoded JPEG is copied into `rgba8unorm` unchanged (the
 * bytes are sRGB-encoded) and BOUND through an `rgba8unorm-srgb` view, so every sample a pass
 * takes is already scene-linear (the hardware decodes before filtering: bilinear taps mix linear
 * values). Chosen over a shader decode in every user: one switch, no pass can forget it, and the
 * VFX blocks / background shader stay unchanged. Depth (r32float metres), mask and confidence
 * (r8unorm data, not colour) are viewed as stored.
 */
export type CaptureKey = 'rgb' | 'depth' | 'mask' | 'confidence';

/** Storage format of each capture texture. */
export const CAPTURE_TEXTURE_FORMAT: Record<CaptureKey, GPUTextureFormat> = {
  rgb: 'rgba8unorm',
  depth: 'r32float',
  mask: 'r8unorm',
  confidence: 'r8unorm',
};

/** The format a pass sees (`CaptureTextures.rgb` decodes sRGB -> linear on sampling). */
export const CAPTURE_VIEW_FORMAT: Record<CaptureKey, GPUTextureFormat> = {
  ...CAPTURE_TEXTURE_FORMAT,
  rgb: 'rgba8unorm-srgb',
};

// GPUTextureUsage values (spec constants; no GPU globals at module scope, so Node tests load it).
const COPY_DST = 0x02;
const TEXTURE_BINDING = 0x04;
const RENDER_ATTACHMENT = 0x10;

export function createCaptureTexture(
  device: GPUDevice,
  key: CaptureKey,
  width: number,
  height: number,
): GPUTexture {
  const rgb = key === 'rgb';
  return device.createTexture({
    label: `capture ${key}`,
    size: [width, height],
    format: CAPTURE_TEXTURE_FORMAT[key],
    // RENDER_ATTACHMENT: copyExternalImageToTexture needs it.
    usage: TEXTURE_BINDING | COPY_DST | (rgb ? RENDER_ATTACHMENT : 0),
    viewFormats: rgb ? [CAPTURE_VIEW_FORMAT.rgb] : [],
  });
}

/** The view passes bind (CaptureTextures fields). */
export function captureTextureView(texture: GPUTexture, key: CaptureKey): GPUTextureView {
  return texture.createView({ format: CAPTURE_VIEW_FORMAT[key] });
}
