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
