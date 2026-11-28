import { useEffect, useState } from 'react';
import { formatElapsed, summarizeConnection } from './controls-model';
import { useSource } from './source-store';

/**
 * V03 (0013: control borders >= 3:1, Show targets >= 32 px): the inspector's control colours with
 * a --vj-control-border edge. Production keeps the dense 20 px rows the bar had (the border is
 * inside that height, so the wrapped bar does not grow); 32 px under the Show layout (the app root
 * carries `data-ui-layout`).
 */
const SHOW_32 = '[[data-ui-layout=show]_&]:h-8 [[data-ui-layout=show]_&]:min-w-8';
const EDGE = 'rounded border border-vj-control-border bg-vj-control-bg text-vj-control-fg';
const BTN = `inline-flex h-5 shrink-0 items-center justify-center whitespace-nowrap px-2 ${EDGE} hover:brightness-125 disabled:cursor-not-allowed disabled:opacity-50 ${SHOW_32}`;

/**
 * Operator controls for the iPhone link and recording (Tailwind, operator layer only): the link
 * state (opens the capture debug view) and Record / Stop with elapsed time. U08: clip playback
 * (clip list, Play / Pause / Stop, Loop, seek) moved to the Source panel (`SourcePanel.tsx`).
 * Talks to `window.api.capture`; frames reach the renderer through the usual capture source,
 * nothing here touches them.
 */
const TONE: Record<string, string> = {
  idle: 'bg-neutral-800 text-neutral-300',
  ok: 'bg-emerald-900 text-emerald-200',
  warn: 'bg-amber-900 text-amber-200',
  error: 'bg-red-900 text-red-200',
};

export type CaptureControlsProps = {
  onOpenDebug?: () => void;
  /**
   * V02, Show layout (decision 0013 "no developer readouts"): only what a performer needs here,
   * recording (Record / Stop rec, elapsed, dropped frames, errors). The link state is the header's
   * iPhone chip; playback is the Source panel (U08); the connection detail / capture debug link and
   * the frame counts are Production tools.
   */
  show?: boolean;
};

export function CaptureControls({ onOpenDebug, show = false }: CaptureControlsProps = {}) {
  const api = window.api?.capture;
  // U08: the window's shared capture status (capture/source-store.ts; it also re-lists the
  // recordings when one ends, for the Source and Assets panels)
  const { status } = useSource();
  const [error, setError] = useState<string | null>(null);
  const [, tick] = useState(0);

  const rec = status?.recording;
  const recording = rec?.active === true;

  // Smooth elapsed display between the ~2 Hz status pushes.
  useEffect(() => {
    if (!recording) return;
    const t = setInterval(() => tick((n) => n + 1), 200);
    return () => clearInterval(t);
  }, [recording]);

  const run = (fn: () => Promise<unknown>) => () => {
    setError(null);
    fn().catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  };

  if (!api) return null;
  const conn = summarizeConnection(status);
  // U07: the bar wraps onto more rows in a narrow Code panel (760 px window) instead of being cut
  // off on the right
  return (
    <div
      className="border-vj-panel-border bg-vj-panel text-vj-panel-fg flex min-h-8 flex-none flex-wrap items-center gap-x-3 gap-y-1 border-t px-3 py-1 text-xs whitespace-nowrap"
      data-slot="capture-controls"
    >
      {/* Fixed-width slots: the controls after them never shift when the connection state
          (label / detail text) changes. Long text truncates; the title carries it in full. */}
      {!show && (
        <>
          <button
            type="button"
            className={`border-vj-control-border inline-block h-5 w-48 max-w-full shrink-0 truncate rounded border px-2 text-left leading-[18px] [[data-ui-layout=show]_&]:h-8 [[data-ui-layout=show]_&]:leading-[30px] ${TONE[conn.tone]}`}
            data-slot="capture-conn"
            data-tone={conn.tone}
            title={`${conn.label} - click to open the capture debug view (Cmd/Ctrl+Shift+D)`}
            onClick={onOpenDebug}
          >
            {conn.label}
          </button>
          <span
            className={`inline-block h-5 w-48 max-w-full shrink-0 truncate leading-5 ${conn.tone === 'error' ? 'text-red-400' : 'text-amber-300'}`}
            data-slot="capture-conn-detail"
            title={conn.detail}
          >
            {conn.detail}
          </span>
          <span className="opacity-40">|</span>
        </>
      )}
      {recording ? (
        <button className={`${BTN} w-16`} onClick={run(() => api.stopRecording())}>
          Stop rec
        </button>
      ) : (
        <button className={`${BTN} w-16`} onClick={run(() => api.startRecording())}>
          Record
        </button>
      )}
      <span
        className="inline-block w-44 max-w-full shrink-0 truncate font-mono tabular-nums"
        data-slot="rec-elapsed"
      >
        {recording ? <span className="text-red-400">● </span> : null}
        {formatElapsed(rec?.elapsedMs ?? 0, true)}
        {!show && rec && rec.file ? ` · ${rec.frames} fr` : ''}
        {rec && rec.droppedToDisk > 0 ? ` · ${rec.droppedToDisk} dropped` : ''}
        {rec?.error ? ` · ${rec.error}` : ''}
      </span>
      {error ? <span className="min-w-0 truncate text-red-400">{error}</span> : null}
    </div>
  );
}
