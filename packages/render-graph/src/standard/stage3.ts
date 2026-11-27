/**
 * Runs a stage-3 gpu-pass `Pass` on the graph unchanged (T404 migration): its slot is its queue
 * (the four `PASS_SLOTS` are the first four DEFAULT_QUEUES, same order), its `FrameTargets` are two
 * graph textures, and the host-specific inputs (CPU camera, Camera uniform buffer, capture
 * textures) come from a callback per view.
 *
 * Notes for hosts:
 * - The stage-3 protocol cleared the targets before the passes: add `clearPass` first.
 * - `prepare` runs once per view that runs the pass. A stage-3 pass that advances state in
 *   `prepare` (simulation) should run in one view only (`views`) until it is split into
 *   `prepareFrame` (once per frame) and a per-view draw.
 */
import type { CaptureTextures, FrameContext, Pass, PassCamera } from '@render-riff/gpu-pass';
import type { GraphPass, PassContext } from '../pass';

export interface Stage3Inputs<C extends PassCamera> {
  cam: C;
  cameraBuffer: GPUBuffer;
  capture: CaptureTextures;
}

export interface Stage3PassOptions<C extends PassCamera, V> {
  /** Colour / depth targets (graph texture names). */
  color: string;
  depth: string;
  /** Other graph resources the pass reads (for JSON / validation only). */
  reads?: readonly string[];
  /** Restrict to these views. */
  views?: readonly string[];
  /** Host inputs for this view (called in prepare and encode). */
  inputs: (ctx: PassContext<V>) => Stage3Inputs<C>;
}

export function stage3Pass<C extends PassCamera, V = unknown>(
  pass: Pass<C>,
  opts: Stage3PassOptions<C, V>,
): GraphPass<V> {
  const frameContext = (ctx: PassContext<V>): FrameContext<C> => {
    const color = ctx.resources.texture(opts.color);
    const depth = ctx.resources.texture(opts.depth);
    const i = opts.inputs(ctx);
    return {
      device: ctx.device,
      cam: i.cam,
      cameraBuffer: i.cameraBuffer,
      capture: i.capture,
      colorFormat: color.format,
      depthFormat: depth.format,
      time: ctx.frame.time,
      dt: ctx.frame.dt,
      frameIndex: ctx.frame.frameIndex,
    };
  };
  return {
    name: pass.name,
    queue: pass.slot,
    reads: [...(opts.reads ?? []), opts.color, opts.depth],
    writes: [opts.color, opts.depth],
    views: opts.views,
    prepare: pass.prepare ? (ctx) => pass.prepare!(frameContext(ctx)) : undefined,
    encode(encoder, ctx) {
      const color = ctx.resources.texture(opts.color);
      const depth = ctx.resources.texture(opts.depth);
      pass.encode(
        encoder,
        {
          color: color.mip(0),
          colorFormat: color.format,
          depth: depth.mip(0),
          depthFormat: depth.format,
          width: color.width,
          height: color.height,
        },
        frameContext(ctx),
      );
    },
    afterSubmit: pass.afterSubmit ? () => pass.afterSubmit!() : undefined,
    destroy: pass.destroy ? () => pass.destroy!() : undefined,
  };
}
