/**
 * F6-6 PROVISIONAL (Q-F64 not answered yet; built as the plan's recommended option (a) in its
 * smallest form): a viewer without WebGPU gets a plain message naming the requirement. Option (a)'s
 * optional user video / image, or a WebGL2 player, replace this one function.
 */
import { failureMessage, type PlayerFailure } from './failures';
import type { StatusView } from './status-view';

export function showNoWebGpu(
  view: StatusView,
  f: PlayerFailure & { kind: 'no-webgpu' | 'no-adapter' },
): void {
  view.fatal(failureMessage(f).text);
}
