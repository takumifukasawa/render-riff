import { useCallback, useEffect, useRef, useState } from 'react';
import type { CaptureStatus, RecordingInfo } from '../../../shared/capture';
import { clipLabel, formatElapsed } from './controls-model';

const BTN = 'rounded bg-neutral-800 px-2 py-0.5 hover:bg-neutral-700 disabled:opacity-40';

/**
 * Operator controls for recording / playback (Tailwind, operator layer only): Record / Stop with
 * elapsed time, the clip list, Play / Loop / Stop. Talks to `window.api.capture`; frames reach
 * the renderer through the usual capture source, nothing here touches them.
 */
export function CaptureControls() {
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
  return (
    <div
      className="border-vj-panel-border bg-vj-panel text-vj-panel-fg flex flex-wrap items-center gap-3 border-t px-3 py-1 text-xs"
      data-slot="capture-controls"
    >
      {recording ? (
        <button className={BTN} onClick={run(() => api.stopRecording())}>
          Stop rec
        </button>
      ) : (
        <button className={BTN} onClick={run(() => api.startRecording())}>
          Record
        </button>
      )}
      <span className="font-mono" data-slot="rec-elapsed">
        {recording ? <span className="text-red-400">● </span> : null}
        {formatElapsed(rec?.elapsedMs ?? 0, true)}
        {rec && rec.file ? ` · ${rec.frames} fr` : ''}
        {rec && rec.droppedToDisk > 0 ? ` · ${rec.droppedToDisk} dropped` : ''}
        {rec?.error ? ` · ${rec.error}` : ''}
      </span>
      <span className="opacity-40">|</span>
      <select
        className="max-w-72 rounded bg-neutral-800 px-1 py-0.5"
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
      <label className="flex items-center gap-1">
        <input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} />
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
      {playing ? (
        <span className="font-mono opacity-80" data-slot="play-state">
          playing {play.index + 1}/{play.count}
          {play.loop ? ` · loop ${play.loops + 1}` : ''}
        </span>
      ) : null}
      {error ? <span className="text-red-400">{error}</span> : null}
    </div>
  );
}
