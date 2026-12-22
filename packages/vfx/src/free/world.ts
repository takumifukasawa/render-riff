/**
 * Stage-3 world transform + look of the free particles (T309i): their defaults and the maths. The
 * particles live in the stage-1 unit space (radius 0.2..1.5 around the origin); stage 3 maps them
 * `offset + scale * position` (free-world.ts) and draws each as a `pointSize` px quad, colour x
 * `opacity` (the `OutputFreePoint` module).
 */
export interface FreeWorldLook {
  offset: readonly [number, number, number];
  scale: number;
  pointSize: number;
  opacity: number;
}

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
 * by the stage-1 shader (render.ts) and the `OutputFreePoint` module (blocks-free.ts).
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

/** Particles drawn for a throttle value (0 = nothing); `OutputFreePoint` has the same rule. */
export function freeDrawCount(count: number, throttle: number): number {
  const t = Number.isFinite(throttle) ? Math.min(1, Math.max(0, throttle)) : 0;
  return Math.round(count * t * t);
}
