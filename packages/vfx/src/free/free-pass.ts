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
 */
import {
  beginLoadPass,
  type FrameContext,
  type FrameTargets,
  type Pass,
} from '@render-riff/gpu-pass';
import { defineParams, ParamSet } from '@render-riff/params';
import type { FreeParticlesGpu } from './free-gpu';
import { FREE_WORLD_DEFAULTS, pointInFront, type FreeWorldLook } from './world';

export const FREE_PARTICLES_LANE_ID = 'free-particles';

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
}

export class FreeParticlesPass implements Pass {
  readonly name = 'free-particles';
  readonly slot = 'transparent' as const;
  readonly params = new ParamSet(FREE_PARTICLES_PARAMS);
  /** First phone pose + 1.5 m forward (null until a pose was seen). */
  private anchor: [number, number, number] | null = null;

  constructor(private readonly o: FreeParticlesPassOptions) {
    if (o.initialThrottle !== undefined) this.params.setAny('throttle', o.initialThrottle);
  }

  /** Particles drawn this frame, for the HUD / dev hook. */
  drawn(): number {
    const g = this.o.source();
    return g ? freeDrawCount(g.count, this.params.get('throttle') as number) : 0;
  }

  /** The stage-3 world transform + look from the params. */
  look(): FreeWorldLook {
    const p = this.params;
    if (!this.anchor) {
      const pose = this.o.pose?.();
      if (pose) this.anchor = pointInFront(pose);
    }
    const base = p.get('world.anchor') && this.anchor ? this.anchor : [0, 0, 0];
    return {
      offset: [
        base[0]! + p.get('world.x'),
        base[1]! + p.get('world.y'),
        base[2]! + p.get('world.z'),
      ],
      scale: p.get('world.scale'),
      pointSize: p.get('pointSize'),
      opacity: p.get('opacity'),
    };
  }

  encode(encoder: GPUCommandEncoder, targets: FrameTargets, ctx: FrameContext): void {
    const g = this.o.source();
    if (!g || g.device !== ctx.device) return;
    const count = freeDrawCount(g.count, this.params.get('throttle') as number);
    if (count === 0) return;
    const pass = beginLoadPass(encoder, targets, 'free-particles');
    g.drawWorld(pass, {
      look: this.look(),
      cameraBuffer: ctx.cameraBuffer,
      colorFormat: targets.colorFormat,
      depthFormat: targets.depthFormat,
      count,
    });
    pass.end();
  }
}
