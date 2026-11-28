import { useCallback, useEffect, useRef, useState } from 'react';
import type { CaptureStatus, RecordingInfo } from '../../../shared/capture';
import { clampSeekIndex, clipLabel, formatElapsed, summarizeConnection } from './controls-model';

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
 * Operator controls for recording / playback (Tailwind, operator layer only): Record / Stop with
 * elapsed time, the clip list, Play / Loop / Stop. Talks to `window.api.capture`; frames reach
 * the renderer through the usual capture source, nothing here touches them.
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
   * iPhone chip; playback is the header transport; the connection detail / capture debug link, the
   * clip list, seek and the frame counts are Production tools.
   */
  show?: boolean;
};

export function CaptureControls({ onOpenDebug, show = false }: CaptureControlsProps = {}) {
  const api = window.api?.capture;
  const [status, setStatus] = useState<CaptureStatus | null>(null);
  const [clips, setClips] = useState<RecordingInfo[]>([]);
  const [selected, setSelected] = useState('');
  const [loop, setLoop] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [, tick] = useState(0);

  const applyList = useCallback((list: RecordingInfo[]) => {
    setClips(list);
    setSelected((cur) => (list.some((c) => c.file === cur) ? cur : (list[0]?.file ?? '')));
  }, []);
  const refresh = useCallback(() => {
    api
      ?.listRecordings()
      .then(applyList)
      .catch((e: unknown) => setError(String(e)));
  }, [api, applyList]);

  const wasRecording = useRef(false);
  useEffect(() => {
    if (!api) return;
    api
      .listRecordings()
      .then(applyList)
      .catch((e: unknown) => setError(String(e)));
    return api.onStatus((s) => {
      setStatus(s);
      // Re-list when a recording ends (also when it stopped by itself at maxSeconds).
      const active = s.recording?.active === true;
      if (wasRecording.current && !active) {
        api
          .listRecordings()
          .then(applyList)
          .catch((e: unknown) => setError(String(e)));
      }
      wasRecording.current = active;
    });
  }, [api, applyList]);

  const rec = status?.recording;
  const play = status?.playback;
  const recording = rec?.active === true;
  const playing = play?.active === true;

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
      {!show && (
        <>
          <span className="opacity-40">|</span>
          <select
            className={`h-5 w-72 max-w-full shrink-0 px-1 ${EDGE} ${SHOW_32}`}
            value={selected}
            onChange={(e) => setSelected(e.target.value)}
            onFocus={refresh}
            aria-label="Recorded clip"
          >
            {clips.length === 0 ? <option value="">no clips</option> : null}
            {clips.map((c) => (
              <option key={c.file} value={c.file}>
                {clipLabel(c)}
              </option>
            ))}
          </select>
          <label className={`flex shrink-0 items-center gap-1 ${SHOW_32}`}>
            <input
              type="checkbox"
              className="h-4 w-4 accent-emerald-500"
              checked={loop}
              onChange={(e) => setLoop(e.target.checked)}
            />
            Loop
          </label>
          <button
            className={BTN}
            disabled={!selected}
            onClick={run(() => api.play({ file: selected, loop }))}
          >
            Play
          </button>
          <button className={BTN} disabled={!playing} onClick={run(() => api.stopPlayback())}>
            Stop
          </button>
          <button
            className={`${BTN} w-16`}
            data-slot="play-pause"
            disabled={!playing}
            onClick={run(() => api.pausePlayback(!play?.paused))}
          >
            {playing && play.paused ? 'Resume' : 'Pause'}
          </button>
          <input
            type="range"
            aria-label="Seek"
            data-slot="play-seek"
            className={`h-4 w-40 shrink-0 accent-emerald-500 ${SHOW_32}`}
            disabled={!playing}
            min={0}
            max={playing ? Math.max(0, play.count - 1) : 0}
            step={1}
            value={playing ? clampSeekIndex(play.index, play.count) : 0}
            onChange={(e) =>
              playing &&
              run(() => api.seekPlayback(clampSeekIndex(Number(e.target.value), play.count)))()
            }
          />
          <span
            className="inline-block w-48 max-w-full shrink-0 truncate font-mono tabular-nums opacity-80"
            data-slot="play-state"
          >
            {playing
              ? `${play.paused ? 'paused' : 'playing'} ${Math.max(0, play.index) + 1}/${play.count}${play.loop ? ` · loop ${play.loops + 1}` : ''}`
              : 'stopped'}
          </span>
        </>
      )}
      {error ? <span className="min-w-0 truncate text-red-400">{error}</span> : null}
    </div>
  );
}
