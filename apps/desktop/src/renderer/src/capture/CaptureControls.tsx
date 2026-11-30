import { useEffect, useState } from 'react';
import { formatElapsed, summarizeConnection } from './controls-model';
import { Button, Chip, Tooltip, type TooltipProps } from '../kit';
import { useSource } from './source-store';

/**
 * Operator controls for the iPhone link and recording (Tailwind, operator layer only): the link
 * state (opens the capture debug view) and Record / Stop with elapsed time. U08: clip playback
 * (clip list, Play / Pause / Stop, Loop, seek) moved to the Source panel (`SourcePanel.tsx`).
 * Talks to `window.api.capture`; frames reach the renderer through the usual capture source,
 * nothing here touches them.
 */
/** A text slot whose full text is the tooltip (only when there is text). */
function ReadoutSlot({ tip, children }: { tip: string; children: TooltipProps['children'] }) {
  return tip ? <Tooltip text={tip}>{children}</Tooltip> : children;
}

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
          <Chip
            wide
            slot="capture-conn"
            tone={conn.tone}
            tip={`${conn.label} - click to open the capture debug view (Cmd/Ctrl+Shift+D)`}
            onClick={onOpenDebug}
          >
            {conn.label}
          </Chip>
          <ReadoutSlot tip={conn.detail}>
            <span
              className={`rr-slot-wide ${conn.tone === 'error' ? 'text-vj-state-danger-fg' : 'text-vj-state-warn-fg'}`}
              data-slot="capture-conn-detail"
            >
              {conn.detail}
            </span>
          </ReadoutSlot>
          <span className="opacity-40">|</span>
        </>
      )}
      <Button
        className="w-16"
        onClick={run(() => (recording ? api.stopRecording() : api.startRecording()))}
      >
        {recording ? 'Stop rec' : 'Record'}
      </Button>
      <span className="rr-slot-time font-mono tabular-nums" data-slot="rec-elapsed">
        {recording ? <span className="text-vj-state-danger-fg">● </span> : null}
        {formatElapsed(rec?.elapsedMs ?? 0, true)}
        {!show && rec && rec.file ? ` · ${rec.frames} fr` : ''}
        {rec && rec.droppedToDisk > 0 ? ` · ${rec.droppedToDisk} dropped` : ''}
        {rec?.error ? ` · ${rec.error}` : ''}
      </span>
      {error ? <span className="min-w-0 truncate text-vj-state-danger-fg">{error}</span> : null}
    </div>
  );
}
