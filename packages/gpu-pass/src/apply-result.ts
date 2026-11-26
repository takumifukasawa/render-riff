import type { BuildTimings, PipelineError, ShaderMessage } from './build-pipeline';

/**
 * Result of building + swapping a live-edited pipeline (shape shared with the stage-1 Engine's
 * `ApplyResult`, so the app's apply controller can drive either).
 */
export interface PipelineApplyResult {
  kind: 'compute' | 'render';
  revision: number;
  /**
   * applied: swapped in at a frame boundary (or immediately, `firstFrameAt` null, when nothing
   * is running). failed: did not build, the last good pipeline keeps running. stale: superseded
   * by a newer revision. disposed: the owner was released before the swap.
   */
  status: 'applied' | 'failed' | 'stale' | 'disposed';
  messages: ShaderMessage[];
  pipelineError: PipelineError | null;
  timings: BuildTimings & { firstFrameAt: number | null };
  deviceLost: { reason: string; message: string } | null;
}
