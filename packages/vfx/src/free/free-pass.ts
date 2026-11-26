/**
 * The free-particles lane as a stage-3 `Pass` (transparent slot): it DRAWS the particle state of
 * a host-owned `FreeParticlesGpu` in world space through the shared Camera block, depth-tested
 * against the CG + real-depth targets (additive, no depth write). It never simulates: the
 * simulation (the editable `acceleration` compute) is stepped by the stage-1 host's frame loop
 * (`Engine`), so there is one particle system, one buffer, one compute pipeline, whichever views
 * are open. The host hands the GPU object over through `source` (null / another device = not
 * ready, nothing is drawn).
 *
 * Params (`vfx.free-particles`, MIDI-bindable): `throttle` 0..1, default 0 = off (like every
 * lane); drawn count = round(count x throttle^2).
 */
import {
  beginLoadPass,
  type FrameContext,
  type FrameTargets,
  type Pass,
} from '@render-riff/gpu-pass';
import { defineParams, ParamSet } from '@render-riff/params';
import type { FreeParticlesGpu } from './free-gpu';

export const FREE_PARTICLES_LANE_ID = 'free-particles';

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
}

export class FreeParticlesPass implements Pass {
  readonly name = 'free-particles';
  readonly slot = 'transparent' as const;
  readonly params = new ParamSet(FREE_PARTICLES_PARAMS);

  constructor(private readonly o: FreeParticlesPassOptions) {
    if (o.initialThrottle !== undefined) this.params.setAny('throttle', o.initialThrottle);
  }

  /** Particles drawn this frame, for the HUD / dev hook. */
  drawn(): number {
    const g = this.o.source();
    return g ? freeDrawCount(g.count, this.params.get('throttle') as number) : 0;
  }

  encode(encoder: GPUCommandEncoder, targets: FrameTargets, ctx: FrameContext): void {
    const g = this.o.source();
    if (!g || g.device !== ctx.device) return;
    const count = freeDrawCount(g.count, this.params.get('throttle') as number);
    if (count === 0) return;
    const pass = beginLoadPass(encoder, targets, 'free-particles');
    g.drawWorld(pass, {
      cameraBuffer: ctx.cameraBuffer,
      colorFormat: targets.colorFormat,
      depthFormat: targets.depthFormat,
      count,
    });
    pass.end();
  }
}
