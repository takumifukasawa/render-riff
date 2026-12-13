/**
 * The free-particles lane as a stage-3 `Pass` (transparent slot): it DRAWS the particle state of
 * a host-owned `FreeParticlesGpu` in world space through the shared Camera block, depth-tested
 * against the CG + real-depth targets (additive, no depth write). It never simulates: the
 * simulation (the editable `acceleration` compute) is stepped by the stage-1 host's frame loop
 * (`Engine`), so there is one particle system, one buffer, one compute pipeline, whichever views
 * are open. The host hands the GPU object over through `source` (null / another device = not
 * ready, nothing is drawn).
 *
 * Params (`vfx.free-particles`, all MIDI-bindable): `throttle` 0..1, default 0 = off (like every
 * lane); drawn count = round(count x throttle^2). The stage-1 particles live in a small unit
 * space around the origin (radius 0.2..1.5), so the stage-3 draw has its own world transform and
 * look: `world.anchor`, `world.x/y/z` (offset, m), `world.scale` (uniform), `pointSize` (px), `opacity`. Default:
 * anchored (offset relative to the point 1.5 m along the first phone pose's forward axis), scale
 * 0.4 (shell radius 0.08..0.6 m), 3 px, opacity 0.25.
 *
 * Like every lane, Throttle <= 0.01 for 1 s puts it to sleep: the host is told to stop stepping
 * the simulation (`setSimulationPaused(true)`; Engine.setFreeParticlesPaused) and resumes the
 * moment the throttle rises or the pass is destroyed. GPU time of the draw: `stats().ms`
 * (timestamp-query, "cpu" fallback). The lane has no live GLSL `update` slot here and no
 * lanes.config.json entry (it is not an effect of the VfxLayer: its simulation is the host's
 * `acceleration`).
 */
import { FREE_PARTICLES_LANE_ID } from '@render-riff/features';
import { type FrameContext, type FrameTargets, type Pass } from '@render-riff/gpu-pass';
import {
  defineParams,
  createParamSet,
  type ParamSet,
  type ParamSchema,
  setParamAny,
  getParam,
} from '@render-riff/params';
import {
  LaneTimer,
  type TimingSource,
  createLaneTimer,
  passWritesLaneTimer,
  afterPassLaneTimer,
  afterSubmitLaneTimer,
  disposeLaneTimer,
} from '../gpu/timing';
import { SleepTimer, createSleepTimer, sleepingSleepTimer, updateSleepTimer } from '../spawn';
import type { FreeParticlesGpu } from './free-gpu';
import { drawWorldFreeParticlesGpu } from './free-gpu';
import { FREE_WORLD_DEFAULTS, pointInFront, type FreeWorldLook } from './world';

export { FREE_PARTICLES_LANE_ID } from '@render-riff/features';

const worldParam = (axis: 'x' | 'y' | 'z', def: number) => ({
  id: `world.${axis}`,
  label: `offset ${axis}`,
  group: 'world',
  unit: 'm',
  type: 'float' as const,
  default: def,
  min: -20,
  max: 20,
  midi: true,
  liveSafe: true,
  description: `World position of the particle space origin (${axis}), metres.`,
});

export const FREE_PARTICLES_PARAMS = defineParams(`vfx.${FREE_PARTICLES_LANE_ID}`, [
  {
    id: 'throttle',
    label: 'Throttle',
    group: 'lane',
    type: 'float',
    default: 0,
    min: 0,
    max: 1,
    midi: true,
    liveSafe: true,
    description: 'Drawn particles = count x Throttle^2 (the simulation always runs in the host).',
  },
  {
    id: 'world.anchor',
    label: 'anchor to phone',
    group: 'world',
    type: 'bool',
    default: true,
    midi: true,
    description:
      'On: offset is relative to the point 1.5 m in front of the first phone pose. Off: absolute world position.',
  },
  worldParam('x', FREE_WORLD_DEFAULTS.offset[0]),
  worldParam('y', FREE_WORLD_DEFAULTS.offset[1]),
  worldParam('z', FREE_WORLD_DEFAULTS.offset[2]),
  {
    id: 'world.scale',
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
  {
    id: 'pointSize',
    label: 'point size',
    group: 'look',
    unit: 'px',
    type: 'float',
    default: FREE_WORLD_DEFAULTS.pointSize,
    min: 1,
    max: 32,
    midi: true,
    liveSafe: true,
    description: 'Screen-space size of each particle quad.',
  },
  {
    id: 'opacity',
    label: 'opacity',
    group: 'look',
    type: 'float',
    default: FREE_WORLD_DEFAULTS.opacity,
    min: 0,
    max: 8,
    midi: true,
    liveSafe: true,
    description: 'Brightness multiplier of the additive colour.',
  },
]);

/** Particles drawn for a throttle value (0 = nothing). */
export function freeDrawCount(count: number, throttle: number): number {
  const t = Number.isFinite(throttle) ? Math.min(1, Math.max(0, throttle)) : 0;
  return Math.round(count * t * t);
}

export interface FreeParticlesPassOptions {
  /** The host's particle system for the shared device; null until it exists. */
  source: () => FreeParticlesGpu | null;
  initialThrottle?: number;
  /** Latest phone camera-to-world (column-major); the anchor latches on the first one. */
  pose?: () => ArrayLike<number> | null;
  /**
   * Camera-to-world of the camera the operator is looking through (the free camera), used while
   * no phone pose exists: the anchor is then 1.5 m in front of it, latched when the lane wakes
   * (not the world origin). A phone pose seen later does not move it; `reanchor()` does.
   */
  fallbackPose?: () => ArrayLike<number> | null;
  /**
   * Called when the lane falls asleep (true: Throttle <= 0.01 for 1 s) or wakes (false). The host
   * stops / resumes stepping the particle simulation. Also called with false on `destroy`.
   */
  setSimulationPaused?: (paused: boolean) => void;
}

export interface FreeParticlesStats {
  throttle: number;
  /** Asleep: simulation paused, nothing drawn. */
  sleeping: boolean;
  /** Particles of the host's buffer (0 until it exists). */
  count: number;
  /** Particles drawn this frame. */
  drawn: number;
  /** GPU ms of the draw pass (null until sampled). */
  ms: number | null;
  timing: TimingSource;
}

/** Sample the draw time at most this often. */
const TIMING_INTERVAL_MS = 250;
/** The free-particles param set (typed ids). */
export type FreeParamSet = ParamSet<
  typeof FREE_PARTICLES_PARAMS extends ParamSchema<infer Ds> ? Ds : never
>;

export type FreeParticlesPass = Pass & {
  readonly name: 'free-particles';
  readonly slot: 'transparent';
  readonly params: FreeParamSet;
  /** 1.5 m in front of the first phone pose, or of the fallback camera (null until latched). */
  anchor: [number, number, number] | null;
  /** Where `anchor` came from; a `fallback` one is re-latched whenever the lane wakes. */
  anchorFrom: 'phone' | 'fallback' | null;
  readonly sleep: SleepTimer;
  paused: boolean;
  timer: { device: GPUDevice; t: LaneTimer } | null;
  lastSample: number;
  sampling: boolean;
  readonly o: FreeParticlesPassOptions;
};

export function createFreeParticlesPass(o: FreeParticlesPassOptions): FreeParticlesPass {
  const self: FreeParticlesPass = {
    name: 'free-particles',
    slot: 'transparent' as const,
    params: createParamSet(FREE_PARTICLES_PARAMS),
    anchor: null,
    anchorFrom: null,
    sleep: createSleepTimer(false),
    paused: false,
    timer: null,
    lastSample: -Infinity,
    sampling: false,
    o,
    prepare: (ctx) => prepareFreeParticlesPass(self, ctx),
    encode: (encoder, targets, ctx) => encodeFreeParticlesPass(self, encoder, targets, ctx),
    afterSubmit: () => afterSubmitFreeParticlesPass(self),
    destroy: () => destroyFreeParticlesPass(self),
  };
  if (o.initialThrottle !== undefined) setParamAny(self.params, 'throttle', o.initialThrottle);
  return self;
}

/** Throttle <= 0.01 for 1 s -> pause the host's simulation; wake immediately. */
export function prepareFreeParticlesPass(self: FreeParticlesPass, ctx: FrameContext): void {
  const wasSleeping = sleepingSleepTimer(self.sleep);
  const sleeping = updateSleepTimer(
    self.sleep,
    getParam(self.params, 'throttle') as number,
    ctx.dt,
  );
  // Waking up: a provisional (non-phone) anchor is placed again in front of the camera now.
  if (wasSleeping && !sleeping && self.anchorFrom === 'fallback')
    clearAnchorFreeParticlesPass(self);
  setPausedFreeParticlesPass(self, sleeping);
}

/** Place the cloud again: 1.5 m in front of the phone (or, without one, the free camera) now. */
export function reanchorFreeParticlesPass(self: FreeParticlesPass): void {
  clearAnchorFreeParticlesPass(self);
}

function clearAnchorFreeParticlesPass(self: FreeParticlesPass): void {
  self.anchor = null;
  self.anchorFrom = null;
}

function setPausedFreeParticlesPass(self: FreeParticlesPass, paused: boolean): void {
  if (paused === self.paused) return;
  self.paused = paused;
  self.o.setSimulationPaused?.(paused);
}

export function statsFreeParticlesPass(self: FreeParticlesPass): FreeParticlesStats {
  const g = self.o.source();
  const throttle = getParam(self.params, 'throttle') as number;
  return {
    throttle,
    sleeping: sleepingSleepTimer(self.sleep),
    count: g?.count ?? 0,
    drawn: g ? freeDrawCount(g.count, throttle) : 0,
    ms: self.timer?.t.ms ?? null,
    timing: self.timer?.t.source ?? 'cpu',
  };
}

/** Particles drawn this frame, for the HUD / dev hook. */
export function drawnFreeParticlesPass(self: FreeParticlesPass): number {
  const g = self.o.source();
  return g ? freeDrawCount(g.count, getParam(self.params, 'throttle') as number) : 0;
}

/** The stage-3 world transform + look from the params. */
export function lookFreeParticlesPass(self: FreeParticlesPass): FreeWorldLook {
  const p = self.params;
  if (!self.anchor) {
    const phone = self.o.pose?.();
    const fallback = phone ? null : self.o.fallbackPose?.();
    if (phone) {
      self.anchor = pointInFront(phone);
      self.anchorFrom = 'phone';
    } else if (fallback) {
      self.anchor = pointInFront(fallback);
      self.anchorFrom = 'fallback';
    }
  }
  const base = getParam(p, 'world.anchor') && self.anchor ? self.anchor : [0, 0, 0];
  return {
    offset: [
      base[0]! + getParam(p, 'world.x'),
      base[1]! + getParam(p, 'world.y'),
      base[2]! + getParam(p, 'world.z'),
    ],
    scale: getParam(p, 'world.scale'),
    pointSize: getParam(p, 'pointSize'),
    opacity: getParam(p, 'opacity'),
  };
}

export function encodeFreeParticlesPass(
  self: FreeParticlesPass,
  encoder: GPUCommandEncoder,
  targets: FrameTargets,
  ctx: FrameContext,
): void {
  const g = self.o.source();
  if (!g || g.device !== ctx.device) return;
  const count = freeDrawCount(g.count, getParam(self.params, 'throttle') as number);
  if (count === 0) return;
  if (!self.timer || self.timer.device !== ctx.device)
    self.timer = { device: ctx.device, t: createLaneTimer(ctx.device, 'free-particles') };
  const now = performance.now();
  self.sampling = now - self.lastSample >= TIMING_INTERVAL_MS;
  if (self.sampling) self.lastSample = now;
  const writes = passWritesLaneTimer(self.timer.t) as GPURenderPassTimestampWrites | undefined;
  const pass = encoder.beginRenderPass({
    label: 'free-particles',
    colorAttachments: [{ view: targets.color, loadOp: 'load', storeOp: 'store' }],
    depthStencilAttachment: {
      view: targets.depth,
      depthLoadOp: 'load',
      depthStoreOp: 'store',
    },
    ...(writes && self.sampling ? { timestampWrites: writes } : {}),
  });
  drawWorldFreeParticlesGpu(g, pass, {
    look: lookFreeParticlesPass(self),
    cameraBuffer: ctx.cameraBuffer,
    colorFormat: targets.colorFormat,
    depthFormat: targets.depthFormat,
    count,
  });
  pass.end();
  afterPassLaneTimer(self.timer.t, encoder, self.sampling);
}

export function afterSubmitFreeParticlesPass(self: FreeParticlesPass): void {
  if (self.timer) afterSubmitLaneTimer(self.timer.t);
}

export function destroyFreeParticlesPass(self: FreeParticlesPass): void {
  if (self.timer) disposeLaneTimer(self.timer.t);
  self.timer = null;
  setPausedFreeParticlesPass(self, false);
}
