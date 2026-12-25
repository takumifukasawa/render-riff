/**
 * F6-6 / F6-R1: what the running player hears ends in a visible text (plan f6-export
 * "失敗時の動き"), not only a console line: the timeline audio warning, a function's diagnostics
 * (Pipeline / WGSL included), a project script that failed to load or threw while it ran (PA1:
 * the first exception of each script), an uncaptured WebGPU error (the browser's WGSL compiler or
 * pipeline validation, e.g. Chrome / Safari differences), a lost GPU device (until it is back), and
 * a GPU device that cannot be had after the adapter probe (`noDevice`: the page shows the
 * no-adapter text with the fallback media).
 */
import type { EngineClient } from '../../desktop/src/renderer/src/host/transport';
import type { ScriptErrorEvent } from '../../desktop/src/renderer/src/host/protocol';
import type { DeviceLost } from '../../desktop/src/renderer/src/host/render-host';
import { componentStageLabel } from '../../desktop/src/renderer/src/scripts/script-errors';
import { audioWarning, type PlayerFailure } from './failures';
import type { StatusView } from './status-view';

export type FailureSources = {
  on: EngineClient['on'];
  /** Uncaptured WebGPU errors of the host device. */
  onGpuError(cb: (message: string) => void): void;
  /** The host's device (rejects when requestDevice fails). */
  device: Promise<unknown>;
  noDevice(f: PlayerFailure & { kind: 'no-adapter' }): void;
  /** The device was lost; the host tries to get a new one. */
  onDeviceLost(cb: (l: DeviceLost) => void): void;
  /** Everything runs on a new device again. */
  onDeviceRestored(cb: () => void): void;
  /** The host gave up. */
  onRecoveryFailed(cb: (l: DeviceLost) => void): void;
};

/**
 * The script an exception came from: its file when the output knows it (the app's `rr-script:`
 * frames; an exported script runs from an http URL), else the component type or the module.
 */
const scriptOf = (e: ScriptErrorEvent): string =>
  e.file ?? (e.kind === 'component' ? e.componentType : e.module);

function wireScriptErrors(s: FailureSources, view: StatusView): void {
  // a script on many entities throws once per entity, with changing messages: the first is shown
  // (the others are on the console)
  const shown = new Set<string>();
  s.on('script.error', (e) => {
    const file = scriptOf(e);
    if (shown.has(file)) return;
    shown.add(file);
    const stage = e.kind === 'component' ? componentStageLabel(e) : e.stage;
    view.fail({
      kind: 'script',
      file,
      line: e.line ?? null,
      message: `${stage} threw: ${e.message}`,
    });
  });
}

function wireDeviceLoss(s: FailureSources, view: StatusView): void {
  let recovering: (() => void)[] = [];
  const clear = () => {
    for (const remove of recovering) remove();
    recovering = [];
  };
  const text = (l: DeviceLost) => l.message || l.reason;
  s.onDeviceLost((l) => {
    recovering.push(view.fail({ kind: 'device-lost', recovered: true, message: text(l) }));
  });
  s.onDeviceRestored(clear);
  s.onRecoveryFailed((l) => {
    clear();
    view.fail({ kind: 'device-lost', recovered: false, message: text(l) });
  });
}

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
  wireScriptErrors(s, view);
  wireDeviceLoss(s, view);
  s.onGpuError((message) => view.fail({ kind: 'gpu-error', message }));
  s.device.catch((e: unknown) => s.noDevice({ kind: 'no-adapter', detail: String(e) }));
}
