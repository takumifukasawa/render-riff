/**
 * `vfx.free-particles.world.*` (FU3): where stage 3 puts the free particles. They live in the
 * stage-1 unit space (radius 0.2..1.5 around the origin); every `freeParticles` lane draws them
 * through `world = entity matrix x translate(offset) x scale`, with this one set for all of them.
 * With `anchor` on, the offset is relative to a point 1.5 m in front of the first phone pose, or
 * of the camera the operator looks through while there is no phone pose. The point is latched when
 * the particles are drawn, not when the app starts.
 */
import { FREE_PARTICLES_LANE_ID } from '@render-riff/features';
import {
  createParamSet,
  defineParams,
  getParam,
  type ParamSchema,
  type ParamSet,
} from '@render-riff/params';
import { createSleepTimer, sleepingSleepTimer, updateSleepTimer, type SleepTimer } from '../spawn';
import { FREE_WORLD_DEFAULTS, pointInFront } from './world';

export { FREE_PARTICLES_LANE_ID } from '@render-riff/features';

const offsetParam = <A extends 'x' | 'y' | 'z'>(id: A, def: number) => ({
  id,
  label: `offset ${id}`,
  group: 'world',
  unit: 'm',
  type: 'float' as const,
  default: def,
  min: -20,
  max: 20,
  midi: true,
  liveSafe: true,
  description: `World position of the particle space origin (${id}), metres.`,
});

export const FREE_WORLD_PARAMS = defineParams(`vfx.${FREE_PARTICLES_LANE_ID}.world`, [
  {
    id: 'anchor',
    label: 'anchor to phone',
    group: 'world',
    type: 'bool',
    default: true,
    midi: true,
    description:
      'On: offset is relative to the point 1.5 m in front of the first phone pose. Off: absolute world position.',
  },
  offsetParam('x', FREE_WORLD_DEFAULTS.offset[0]),
  offsetParam('y', FREE_WORLD_DEFAULTS.offset[1]),
  offsetParam('z', FREE_WORLD_DEFAULTS.offset[2]),
  {
    id: 'scale',
    label: 'scale',
    group: 'world',
    type: 'float',
    default: FREE_WORLD_DEFAULTS.scale,
    min: 0.01,
    max: 10,
    midi: true,
    liveSafe: true,
    description: 'Uniform scale of the particle space (stage 1 radius 0.2..1.5 -> metres).',
  },
]);

export type FreeWorldParamSet = ParamSet<
  typeof FREE_WORLD_PARAMS extends ParamSchema<infer Ds> ? Ds : never
>;

/** Camera-to-world matrices (column-major) the anchor is placed in front of; null = none yet. */
export type FreeWorldPoses = {
  phone: ArrayLike<number> | null;
  /** The camera the operator looks through; used only while there is no phone pose. */
  camera: ArrayLike<number> | null;
};

export type FreeWorld = {
  readonly params: FreeWorldParamSet;
  /** 1.5 m in front of the pose it was latched on (null until latched). */
  anchor: [number, number, number] | null;
  /** Where `anchor` came from; a `camera` one is latched again when the particles wake. */
  anchorFrom: keyof FreeWorldPoses | null;
  readonly sleep: SleepTimer;
};

export function createFreeWorld(): FreeWorld {
  return {
    params: createParamSet(FREE_WORLD_PARAMS),
    anchor: null,
    anchorFrom: null,
    sleep: createSleepTimer(false),
  };
}

/** Place the particles again: in front of the phone (or the camera) at the next look. */
export function reanchorFreeWorld(w: FreeWorld): void {
  w.anchor = null;
  w.anchorFrom = null;
}

/** Once per frame with the highest Throttle of the lanes: a wake drops a camera anchor. */
export function tickFreeWorld(w: FreeWorld, throttle: number, dt: number): void {
  const wasSleeping = sleepingSleepTimer(w.sleep);
  const sleeping = updateSleepTimer(w.sleep, throttle, dt);
  if (wasSleeping && !sleeping && w.anchorFrom === 'camera') reanchorFreeWorld(w);
}

/** Latch the anchor if there is none and a pose is known. */
export function latchFreeWorld(w: FreeWorld, poses: FreeWorldPoses): void {
  if (w.anchor) return;
  const from = poses.phone ? 'phone' : 'camera';
  const pose = poses[from];
  if (!pose) return;
  w.anchor = pointInFront(pose);
  w.anchorFrom = from;
}

/** Offset of the particle space's origin now (anchor + `x` / `y` / `z`). */
export function freeWorldOffset(w: FreeWorld): [number, number, number] {
  const p = w.params;
  const [x, y, z] = (getParam(p, 'anchor') ? w.anchor : null) ?? [0, 0, 0];
  return [x + getParam(p, 'x'), y + getParam(p, 'y'), z + getParam(p, 'z')];
}

/** `entity x translate(offset) x scale` (column-major), into `out`. */
export function writeFreeLaneMatrix(
  out: Float32Array | number[],
  entity: ArrayLike<number>,
  offset: readonly [number, number, number],
  scale: number,
): void {
  const e = (c: number, r: number) => entity[c * 4 + r]!;
  for (let r = 0; r < 4; r++) {
    out[12 + r] = e(0, r) * offset[0] + e(1, r) * offset[1] + e(2, r) * offset[2] + e(3, r);
    for (let c = 0; c < 3; c++) out[c * 4 + r] = e(c, r) * scale;
  }
}
