/**
 * Dynamic resolution in the standard passes (T419b, decision 0011 #12): a view with an
 * `activeScale` below 1 draws only into `PassContext.activeRect` (anchored at the origin) of its
 * targets, which keep their size. A pass that writes sets the viewport + scissor to the active
 * rect of its target; a pass that samples maps its coordinates into the active rect of the source
 * and clamps there (texels outside hold stale contents of an earlier, larger frame).
 *
 * With the full rect everything reduces to the previous behaviour: the viewport equals the
 * attachment, the active sizes equal the texture sizes and the clamps equal clamp-to-edge.
 *
 * Plain data + functions (active.test.ts).
 */

export { activeSizeOf, isFullRect, scaleActive, type Size } from '../dyn-res';
import type { Size } from '../dyn-res';

/** Viewport + scissor of a render pass to the origin-anchored rect of `size`. */
export function setActiveViewport(pass: GPURenderPassEncoder, size: Size): void {
  pass.setViewport(0, 0, size.width, size.height, 0, 1);
  pass.setScissorRect(0, 0, size.width, size.height);
}

/**
 * WGSL: the texture UV of pixel position `px` (in texels of a texture of `dims`) clamped to the
 * texel centres of the active `size` (= clamp-to-edge of a texture of that size).
 */
export const ACTIVE_UV_WGSL = /* wgsl */ `
fn rrActiveUv(px: vec2f, size: vec2f, dims: vec2f) -> vec2f {
  return clamp(px, vec2f(0.5), max(size - vec2f(0.5), vec2f(0.5))) / dims;
}
`;

/**
 * An encoder whose render passes get the active viewport + scissor when they attach one of
 * `targets` (the view's colour / depth / G-buffer mips): lets a pass that opens its own render
 * passes (a stage-3 `Pass`) draw into the active rect unchanged. A pass that sets its own viewport
 * afterwards wins. Render passes on other attachments (own offscreen textures) are untouched.
 */
export function activeViewportEncoder(
  encoder: GPUCommandEncoder,
  targets: ReadonlySet<GPUTextureView>,
  size: Size,
): GPUCommandEncoder {
  const hits = (d: GPURenderPassDescriptor) =>
    [...d.colorAttachments].some((a) => a != null && targets.has(a.view as GPUTextureView)) ||
    (d.depthStencilAttachment != null &&
      targets.has(d.depthStencilAttachment.view as GPUTextureView));
  return new Proxy(encoder, {
    get(t, k) {
      if (k === 'beginRenderPass')
        return (d: GPURenderPassDescriptor) => {
          const pass = t.beginRenderPass(d);
          if (hits(d)) setActiveViewport(pass, size);
          return pass;
        };
      const v = Reflect.get(t, k, t) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    },
  });
}
