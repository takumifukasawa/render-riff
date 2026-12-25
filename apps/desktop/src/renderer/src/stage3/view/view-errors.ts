/**
 * What the Stage 3 HUD's error line shows (`Stage3ViewState.error`): one message per cause, each
 * until its cause is over. A failing pass is asked of the render graph, which forgets it when the
 * pass runs again. An uncaptured GPU error is an event without an end: it is shown until none came
 * for `GPU_ERROR_SHOWN_MS`.
 */
import type { GraphPassError } from '@render-riff/render-graph';

export type ViewErrors = {
  /** The device is lost; cleared once the view runs on another one. */
  device: string | null;
  /** The canvas gives no WebGPU context. */
  context: string | null;
  /** The latest capture frame cannot be used. */
  capture: string | null;
  /** The latest uncaptured GPU error, and when it came (ms). */
  gpu: { message: string; at: number } | null;
};

export const GPU_ERROR_SHOWN_MS = 5000;

export function createViewErrors(): ViewErrors {
  return { device: null, context: null, capture: null, gpu: null };
}

/** The line at `now` (null: nothing is wrong); `passes`: the graph's failing passes of this view. */
export function viewErrorLine(
  self: ViewErrors,
  passes: readonly GraphPassError[],
  now: number,
): string | null {
  if (self.device ?? self.context) return self.device ?? self.context;
  const p = passes[0];
  if (p) return `pass ${p.pass} ${p.phase} failed: ${p.message}`;
  if (self.gpu && now - self.gpu.at < GPU_ERROR_SHOWN_MS) return self.gpu.message;
  return self.capture;
}
