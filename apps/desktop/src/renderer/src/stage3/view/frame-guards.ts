/**
 * Pure decisions of the stage-3 view that need no GPU (unit-tested).
 *
 * Pairing: pose, RGB and depth of one frame id must go live together. The view keeps the last
 * uploaded textures, so a frame whose RGB or depth cannot be used must not advance the pose /
 * frameId while that component is already live: spawn and the field splat would unproject the OLD
 * depth with the NEW pose. Such a frame is dropped whole (nothing uploaded, nothing published).
 */
export interface PairingInput {
  /** The view already holds an uploaded RGB / depth texture. */
  hasRgb: boolean;
  hasDepth: boolean;
  /** This frame carries a usable RGB image / depth section. */
  rgbOk: boolean;
  depthOk: boolean;
}

/** True when applying the frame would pair a live (old) texture with this frame's pose. */
export function shouldDropFrame(p: PairingInput): boolean {
  return (p.hasRgb && !p.rgbOk) || (p.hasDepth && !p.depthOk);
}

/** Output target size: each axis at most the device's maxTextureDimension2D (never below 1). */
export function clampTargetSize(
  w: number,
  h: number,
  maxDimension: number | undefined,
): [number, number] {
  const max = Math.max(1, Math.floor(maxDimension ?? Number.POSITIVE_INFINITY));
  return [Math.min(Math.max(1, w), max), Math.min(Math.max(1, h), max)];
}
