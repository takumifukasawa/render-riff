/**
 * The Source panel (U08, decision 0013 addendum "user try-out"): picks the input (iPhone live /
 * recorded clip / none) and holds the clip playback (Play / Pause / Stop, Loop, seek) and the
 * recording list. It replaces the header transport (playback is part of the input). Talks to
 * `window.api.capture`; the state comes from the window's source store (`source-store.ts`, shared
 * with the header chip, the capture bar and the Assets panel) and the pure `source-model.ts`.
 * None of these actions has a key or a MIDI binding, so they call the API directly (decision 0013
 * addendum: they become commands when they get one). Recording itself stays in the capture bar
 * under the code.
 */
import { useState } from 'react';
import { Button, Checkbox, ListRow, Slider, Tooltip } from '../kit';
import { appendConsoleLog, getConsoleLog } from '../console/console-log';
import { clampSeekIndex, clipLabel, summarizeConnection } from './controls-model';
import {
  SOURCE_KINDS,
  SOURCE_LABELS,
  pickClip,
  playbackControls,
  playbackText,
  sourceOf,
  sourceSteps,
  type SourceKind,
  type SourceStep,
} from './source-model';
import { getSourceStore, refreshRecordingsSourceStore, useSource } from './source-store';

const HEADING = 'text-vj-xs text-vj-panel-fg-muted pt-2 pb-1 font-semibold uppercase';

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function SourcePanel() {
  const api = window.api?.capture;
  const { status, recordings, listError } = useSource();
  const [loop, setLoop] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // a new recording (the newest changed) becomes the clip Play plays: record, then Play. A pick is
  // kept with the newest file it was made under and lapses when a newer recording arrives.
  const newest = recordings[0]?.file ?? null;
  const [pickState, setPick] = useState<{ file: string; newest: string | null } | null>(null);
  const selected = pickState && pickState.newest === newest ? pickState.file : null;
  const setSelected = (file: string) => setPick({ file, newest });

  const kind = sourceOf(status);
  const p = status?.playback;
  const playing = p?.active === true;
  const ctl = playbackControls(p);
  const chosen = pickClip(recordings, selected);
  const conn = summarizeConnection(status);

  const fail = (what: string) => (e: unknown) => {
    const text = `${what} failed: ${message(e)}`;
    setError(text);
    appendConsoleLog(getConsoleLog(), { level: 'error', source: 'playback', message: text });
  };
  const nothingToPlay = () => {
    const text = 'nothing to play: no iPhone recordings yet (record one in the capture bar)';
    setError(text);
    appendConsoleLog(getConsoleLog(), { level: 'warn', source: 'playback', message: text });
  };
  const runSteps = async (steps: readonly SourceStep[]) => {
    if (!api) return;
    for (const s of steps) {
      if (s.op === 'stopPlayback') await api.stopPlayback();
      else if (s.op === 'connect') await api.connect({ kind: 'auto' });
      else if (s.op === 'disconnect') await api.disconnect();
      else await api.play({ file: s.file, loop: s.loop });
    }
  };
  const pick = (to: SourceKind) => {
    setError(null);
    const steps = sourceSteps(to, status, { file: chosen, loop });
    if (steps === null) return nothingToPlay();
    void runSteps(steps).catch(fail(`switch to ${SOURCE_LABELS[to]}`));
  };
  const play = () => {
    setError(null);
    if (!api) return;
    if (p?.active && p.paused && (chosen === null || chosen === p.file)) {
      void api.pausePlayback(false).catch(fail('resume'));
      return;
    }
    if (!chosen) return nothingToPlay();
    void api.play({ file: chosen, loop }).catch(fail('play'));
  };
  const canPlay = ctl.canPlay || (playing && chosen !== null && chosen !== p.file);

  if (!api)
    return (
      <div className="bg-vj-panel text-vj-panel-fg h-full p-2 text-xs" data-slot="source-panel">
        Capture is not available in this window.
      </div>
    );
  return (
    <div
      className="bg-vj-panel text-vj-panel-fg flex h-full flex-col gap-1 overflow-auto px-2 pb-2 text-xs"
      data-slot="source-panel"
      data-source={kind}
    >
      <h3 className={HEADING}>Input</h3>
      <div className="flex flex-wrap gap-1" role="group" aria-label="Input">
        {SOURCE_KINDS.map((k) => (
          <Button
            key={k}
            variant={kind === k ? 'primary' : 'default'}
            data-testid={`source-input-${k}`}
            aria-pressed={kind === k}
            tip={
              k === 'live'
                ? 'Use the iPhone live feed (connects the USB link when none is up; stops a clip)'
                : k === 'clip'
                  ? 'Play the chosen recording (default: the newest), looped when Loop is on'
                  : 'No input: stop the clip and drop the iPhone link'
            }
            onClick={() => pick(k)}
          >
            {SOURCE_LABELS[k]}
          </Button>
        ))}
      </div>
      <Tooltip text={conn.detail || conn.label}>
        <p className="text-vj-panel-fg-muted truncate" data-testid="source-link">
          {conn.label}
          {playing ? ' · live paused while a clip plays' : ''}
        </p>
      </Tooltip>

      <h3 className={HEADING}>Playback</h3>
      <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Playback">
        <Button
          // fixed width: "Play" / "Resume" never shifts the buttons after it
          className="w-16"
          data-testid="source-play"
          disabled={!canPlay}
          tip={
            ctl.state === 'paused'
              ? 'Resume the clip'
              : 'Play the chosen recording (default: the newest)'
          }
          onClick={play}
        >
          {ctl.state === 'paused' ? 'Resume' : 'Play'}
        </Button>
        <Button
          data-testid="source-pause"
          disabled={!ctl.canPause}
          tip="Pause the clip (the output keeps rendering the last frame)"
          onClick={() => void api.pausePlayback(true).catch(fail('pause'))}
        >
          Pause
        </Button>
        <Button
          data-testid="source-stop"
          disabled={!ctl.canStop}
          tip="Stop the clip (back to the live feed when the link is up)"
          onClick={() => void api.stopPlayback().catch(fail('stop'))}
        >
          Stop
        </Button>
        <Checkbox data-testid="source-loop" checked={loop} onChange={setLoop}>
          Loop
        </Checkbox>
      </div>
      <Slider
        label="Seek"
        testId="source-seek"
        typed={false}
        disabled={!playing}
        min={0}
        max={playing ? Math.max(0, p.count - 1) : 0}
        step={1}
        value={playing ? clampSeekIndex(p.index, p.count) : 0}
        onChange={(v) =>
          playing && void api.seekPlayback(clampSeekIndex(v, p.count)).catch(fail('seek'))
        }
      />
      <p className="truncate font-mono tabular-nums" data-testid="source-position">
        {playbackText(p, recordings)}
      </p>

      <div className="flex items-center gap-2">
        <h3 className={HEADING}>Recordings</h3>
        <Button
          className="ml-auto"
          tip="List the recordings again"
          onClick={() => void refreshRecordingsSourceStore(getSourceStore())}
        >
          Refresh
        </Button>
      </div>
      {recordings.length === 0 ? (
        <p className="text-vj-panel-fg-muted" data-testid="source-no-clips">
          none yet: record one in the capture bar under the code
        </p>
      ) : (
        <ul
          aria-label="Recordings"
          data-testid="source-clips"
          className="rr-list-scope flex flex-col gap-0.5"
        >
          {recordings.map((c) => {
            const isChosen = c.file === chosen;
            const isPlaying = playing && c.file === p.file;
            return (
              <li key={c.file}>
                <ListRow
                  as="button"
                  className="rr-lrow-line"
                  selected={isChosen}
                  data-file={c.file}
                  aria-pressed={isChosen}
                  tip={`${c.file}: choose it, then Play (double-click plays it)`}
                  onClick={() => setSelected(c.file)}
                  onDoubleClick={() => {
                    setSelected(c.file);
                    setError(null);
                    void api.play({ file: c.file, loop }).catch(fail('play'));
                  }}
                >
                  <span className="min-w-0 truncate">
                    {isPlaying ? '▶ ' : ''}
                    {clipLabel(c)}
                  </span>
                </ListRow>
              </li>
            );
          })}
        </ul>
      )}
      {(error ?? listError) && (
        <p className="text-vj-error" data-testid="source-error" role="alert">
          {error ?? listError}
        </p>
      )}
    </div>
  );
}
