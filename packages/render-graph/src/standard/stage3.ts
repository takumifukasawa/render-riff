/**
 * Runs a stage-3 gpu-pass `Pass` on the graph unchanged (T404 migration): its slot is its queue
 * (the four `PASS_SLOTS` are the first four DEFAULT_QUEUES, same order), its `FrameTargets` are two
 * graph textures, and the host-specific inputs (CPU camera, Camera uniform buffer, capture
 * textures) come from a callback per view.
 *
 * Notes for hosts:
 * - The stage-3 protocol cleared the targets before the passes: add `clearPass` first.
 * - `prepare` runs once per view that runs the pass: it must not advance simulation state. A pass
 *   that simulates implements `simulate` (graph `compute`: once per frame, per fixed step, into the
 *   frame's one encoder, with `frameInputs`) and draws through its queue hook (`drawTransparent`,
 *   or `encode`); such a pass may run in any number of views (T406).
 */
import {
  GBUFFER_ALBEDO,
  GBUFFER_NAMES,
  GBUFFER_NORMAL,
  GBUFFER_VELOCITY,
  SLOT_DRAW_HOOK,
  type CaptureTextures,
  type FrameContext,
  type Pass,
  type PassCamera,
  timelineFieldsOf,
} from '@render-riff/gpu-pass';
import { frameSteps, type GraphPass, type PassContext } from '../pass';
import { activeViewportEncoder, isFullRect } from './active';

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
  /**
   * T414: hand the view's G-buffer (gpu-pass gbuffer.ts resources) to the pass as
   * `FrameTargets.gbuffer` (deferred hosts, opaque / background writers). Default false.
   */
  gbuffer?: boolean;
  /** Restrict to these views. */
  views?: readonly string[];
  /**
   * Host inputs for the compute node (once per frame, not per view): the GAME camera's. null =
   * not ready yet, the node is skipped. Needed by passes that implement `simulate`.
   */
  frameInputs?: () => Stage3Inputs<C> | null;
  /** Host inputs for this view (called in prepare and encode). */
  inputs: (ctx: PassContext<V>) => Stage3Inputs<C>;
}

export function stage3Pass<C extends PassCamera, V = unknown>(
  pass: Pass<C>,
  opts: Stage3PassOptions<C, V>,
): GraphPass<V> {
  const hook = (SLOT_DRAW_HOOK as Record<string, 'drawOpaque' | 'drawTransparent'>)[pass.slot];
  const draw = pass.encode ?? (hook ? pass[hook] : undefined);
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
      ...timelineFieldsOf(ctx.frame),
    };
  };
  return {
    name: pass.name,
    queue: pass.slot,
    reads: [...(opts.reads ?? []), opts.color, opts.depth, ...(opts.gbuffer ? GBUFFER_NAMES : [])],
    writes: [opts.color, opts.depth, ...(opts.gbuffer ? GBUFFER_NAMES : [])],
    views: opts.views,
    prepare: pass.prepare ? (ctx) => pass.prepare!(frameContext(ctx)) : undefined,
    compute: pass.simulate
      ? (encoder, frame, device) => {
          const i = opts.frameInputs?.();
          if (!i) return;
          const { steps, fixedDt } = frameSteps(frame);
          pass.simulate!(encoder, {
            device,
            cam: i.cam,
            cameraBuffer: i.cameraBuffer,
            capture: i.capture,
            time: frame.time,
            fixedDt,
            steps,
            frameIndex: frame.frameIndex,
            ...timelineFieldsOf(frame),
          });
        }
      : undefined,
    encode: draw
      ? (encoder, ctx) => {
          const color = ctx.resources.texture(opts.color);
          const depth = ctx.resources.texture(opts.depth);
          // T419b: render passes on the view's targets draw into the active rect only
          const enc = isFullRect(ctx.activeRect, color)
            ? encoder
            : activeViewportEncoder(
                encoder,
                new Set([
                  color.mip(0),
                  depth.mip(0),
                  ...(opts.gbuffer
                    ? GBUFFER_NAMES.map((n) => ctx.resources.texture(n).mip(0))
                    : []),
                ]),
                ctx.activeRect,
              );
          draw.call(
            pass,
            enc,
            {
              color: color.mip(0),
              colorFormat: color.format,
              depth: depth.mip(0),
              depthFormat: depth.format,
              width: color.width,
              height: color.height,
              gbuffer: opts.gbuffer
                ? {
                    albedo: ctx.resources.texture(GBUFFER_ALBEDO).mip(0),
                    normal: ctx.resources.texture(GBUFFER_NORMAL).mip(0),
                    velocity: ctx.resources.texture(GBUFFER_VELOCITY).mip(0),
                  }
                : undefined,
            },
            frameContext(ctx),
          );
        }
      : undefined,
    afterSubmit: pass.afterSubmit ? () => pass.afterSubmit!() : undefined,
    destroy: pass.destroy ? () => pass.destroy!() : undefined,
  };
}
