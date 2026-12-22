/**
 * Stage-3 world transform + look of the free-particles draw (T309i). The particles live in the
 * stage-1 unit space (radius 0.2..1.5 around the origin); the stage-3 draw maps them
 * `world = offset + scale * position` and draws each as a `pointSize` px quad, colour x `opacity`.
 * The uniform is 2 x vec4: (offset xyz, scale), (pointSize, opacity, 0, 0) (`World` in render.ts).
 */
export interface FreeWorldLook {
  offset: readonly [number, number, number];
  scale: number;
  pointSize: number;
  opacity: number;
}

export const FREE_WORLD_UNIFORM_BYTES = 32;

/** Distance in front of the first phone pose at which the cloud is anchored (m). */
export const FREE_ANCHOR_DISTANCE = 1.5;

/**
 * Defaults: offset (0,0,0) relative to the anchor = the first phone pose's position + 1.5 m along
 * its forward axis (`world.anchor` on; off = offset is an absolute world position), scale 0.4
 * (shell radius 0.08..0.6 m), 3 px points, opacity 0.25 (1M additive points saturate above that).
 */
export const FREE_WORLD_DEFAULTS: FreeWorldLook = {
  offset: [0, 0, 0],
  scale: 0.4,
  pointSize: 3,
  opacity: 0.25,
};

/**
 * Colour of a free particle: mix(slow, fast, clamp(speed * speedScale, 0, 1)) * weight. The pair is
 * sRGB-authored (linearised before the mix); `weight` is the additive share of one particle. Shared
 * by the free-particles shaders (render.ts) and the `OutputFreePoint` module (blocks-free.ts).
 */
export const FREE_COLOR = {
  slowSrgb: [0.15, 0.45, 1],
  fastSrgb: [1, 0.55, 0.2],
  speedScale: 0.6,
  weight: 0.08,
} as const;

/** Point `distance` m along a camera-to-world pose's forward (-Z) axis (column-major 4x4). */
export function pointInFront(
  pose: ArrayLike<number>,
  distance = FREE_ANCHOR_DISTANCE,
): [number, number, number] {
  return [
    pose[12]! - pose[8]! * distance,
    pose[13]! - pose[9]! * distance,
    pose[14]! - pose[10]! * distance,
  ];
}

/** Pack `look` into `out` (8 floats). */
export function writeFreeWorld(out: Float32Array, look: FreeWorldLook): void {
  out[0] = look.offset[0];
  out[1] = look.offset[1];
  out[2] = look.offset[2];
  out[3] = look.scale;
  out[4] = look.pointSize;
  out[5] = look.opacity;
  out[6] = 0;
  out[7] = 0;
}

/** Particles drawn for a throttle value (0 = nothing); `OutputFreePoint` has the same rule. */
export function freeDrawCount(count: number, throttle: number): number {
  const t = Number.isFinite(throttle) ? Math.min(1, Math.max(0, throttle)) : 0;
  return Math.round(count * t * t);
}
