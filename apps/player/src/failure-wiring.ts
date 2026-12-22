/**
 * F6-6 / F6-R1: what the running player hears ends in a visible text (plan f6-export
 * "失敗時の動き"), not only a console line: the timeline audio warning, a function's diagnostics
 * (Pipeline / WGSL included), a project script that failed to load, an uncaptured WebGPU error
 * (the browser's WGSL compiler or pipeline validation, e.g. Chrome / Safari differences), and a
 * GPU device that cannot be had after the adapter probe (`noDevice`: the page shows the
 * no-adapter text with the fallback media).
 */
import type { EngineClient } from '../../desktop/src/renderer/src/host/transport';
import { audioWarning, type PlayerFailure } from './failures';
import type { StatusView } from './status-view';

export type FailureSources = {
  on: EngineClient['on'];
  /** Uncaptured WebGPU errors of the host device. */
  onGpuError(cb: (message: string) => void): void;
  /** The host's device (rejects when requestDevice fails). */
  device: Promise<unknown>;
  noDevice(f: PlayerFailure & { kind: 'no-adapter' }): void;
};

export function wirePlayerFailures(s: FailureSources, view: StatusView): void {
  s.on('script.warn', (e) => {
    const a = audioWarning(e.message);
    if (a) view.fail({ kind: 'audio', ...a });
  });
  s.on('function.diagnostics', (e) => {
    const d = e.diagnostics[0];
    // a missing table entry is already one line (shader-missing)
    if (d && !d.message.includes('shaders.json'))
      view.fail({ kind: 'diagnostics', id: e.id, message: d.message });
  });
  s.on('scripts.state', (e) => {
    for (const d of e.diagnostics ?? [])
      view.fail({ kind: 'script', file: d.file, line: d.line, message: d.message });
  });
  s.onGpuError((message) => view.fail({ kind: 'gpu-error', message }));
  s.device.catch((e: unknown) => s.noDevice({ kind: 'no-adapter', detail: String(e) }));
}
