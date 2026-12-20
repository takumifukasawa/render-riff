/**
 * The Audio row (decision 0037 §2.2-2.5, CA5): a pinned row at the top of the track list while the
 * timeline has `audio`. The label side shows the file name, the Mute button and what is wrong
 * (file missing, decode failed, the output's fallback); the lane side draws the waveform (peaks
 * computed in the editor, `audio-peaks.ts`) aligned to the ticks with the tempo grid on top, and
 * dragging it sideways moves `audio.offset` (one undo step, snapped like every edit). The context
 * menu has Replace audio… and Remove audio; the selected row's detail section holds the file,
 * offset, volume and length. Every edit is one doc op of the `audio` key (audio-ops.ts).
 */
import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react';
import {
  IconButton,
  ListRow,
  Menu,
  NumberField,
  Slider,
  TimelineCanvas,
  Tooltip,
  drawEndLine,
  pointRect,
} from '../kit';
import { drawLaneGrid } from './lane-grid';
import { loadPeaks, peaksFailure } from './audio-peaks';
import { AudioFilePicker } from './audio-picker';
import {
  audioName,
  audioOffset,
  audioOffsetFramesOps,
  audioOffsetOps,
  audioVolume,
  audioVolumeOps,
  setAudioOps,
} from './audio-ops';
import {
  audioRowStatus,
  dragOffset,
  type AudioRowStatus,
  type AudioRowStatusInput,
} from './audio-row-model';
import { TimelineDetailSection } from './TimelineDetail';
import type { PinnedRow, PinnedRowsInput } from './pinned-rows';
import { snapTargetFor } from './time-unit';
import { useAudioFiles } from './use-audio-files';
import { laneGridLines, tickToX } from './view-model-time';
import { audioEndTick, drawWaveform, peaksSeconds, type WaveformPeaks } from './waveform';

/** The pinned row's id (the panel's row selection key). */
export const AUDIO_ROW_ID = 'pinned:audio';
/** The Audio row is three track rows tall (0037 §2.3). */
export const AUDIO_ROW_ROWS = 3;

type PeaksState =
  | { state: 'loading' }
  | { state: 'ready'; peaks: WaveformPeaks }
  | { state: 'failed'; reason: string };

/** The peaks of `file` at `mtimeMs` (null: the file is not listed (yet): nothing to load). */
function usePeaks(file: string | null, mtimeMs: number | null): PeaksState {
  const [s, setS] = useState<PeaksState & { key: string }>({ state: 'loading', key: '' });
  const key = file !== null && mtimeMs !== null ? `${file}\n${mtimeMs}` : '';
  useEffect(() => {
    if (!key || file === null || mtimeMs === null) return;
    let alive = true;
    loadPeaks(file, mtimeMs).then(
      (peaks) => alive && setS({ state: 'ready', peaks, key }),
      (e: unknown) => alive && setS({ state: 'failed', reason: peaksFailure(e), key }),
    );
    return () => {
      alive = false;
    };
  }, [key, file, mtimeMs]);
  // a result of another file / mtime is not shown for this one
  return s.key === key ? s : { state: 'loading' };
}

/** The speaker (the asset icon's path); muted = a cross over the waves. */
function SpeakerIcon({ muted }: { muted: boolean }) {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.3}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-icon={muted ? 'audio-muted' : 'audio'}
    >
      <path d="M2 6v4h2.5L8 13V3L4.5 6z" />
      {muted ? (
        <path d="M10.5 6l4 4M14.5 6l-4 4" />
      ) : (
        <path d="M10.5 5.5a3.5 3.5 0 0 1 0 5M12.3 3.7a6 6 0 0 1 0 8.6" />
      )}
    </svg>
  );
}

export type AudioLabelProps = {
  name: string;
  status: AudioRowStatus;
  muted: boolean;
  /** A director plays the timeline (false: the Mute button is disabled). */
  canMute: boolean;
  selected: boolean;
  onSelect: () => void;
  onMute: (muted: boolean) => void;
  /** A right-click at the pointer. */
  onMenu: (x: number, y: number) => void;
};

/** The track-list side: Mute and the name on the first line, the state under it. */
export function AudioLabel(p: AudioLabelProps) {
  const { status } = p;
  return (
    <Tooltip text={status.tip} ifTruncated={status.tone === 'ok'}>
      <ListRow
        variant="tree"
        role="listitem"
        selected={p.selected}
        tone={status.tone === 'error' ? 'error' : undefined}
        className="rr-tl-audio-label"
        data-testid="timeline-audio-label"
        data-tone={status.tone}
        onClick={p.onSelect}
        onContextMenu={(e) => {
          e.preventDefault();
          p.onMenu(e.clientX, e.clientY);
        }}
      >
        <span className="rr-tl-audio-head">
          <IconButton
            size="sm"
            variant="ghost"
            label={
              p.canMute
                ? p.muted
                  ? 'Unmute audio'
                  : 'Mute audio'
                : 'No director plays this timeline'
            }
            disabled={!p.canMute}
            aria-pressed={p.muted}
            data-testid="timeline-audio-mute"
            onClick={(e) => {
              e.stopPropagation();
              p.onMute(!p.muted);
            }}
          >
            <SpeakerIcon muted={p.muted} />
          </IconButton>
          <span className="rr-truncate rr-tl-audio-name" data-testid="timeline-audio-name">
            {p.name}
          </span>
        </span>
        {status.text && (
          <span
            className="rr-truncate rr-tl-audio-status"
            data-testid="timeline-audio-status"
            data-tone={status.tone}
          >
            {status.text}
          </span>
        )}
      </ListRow>
    </Tooltip>
  );
}

const framesText = (ticks: number, tpf: number): number => Math.round((ticks / tpf) * 100) / 100;
const secondsText = (ticks: number, res: number): string => `${(ticks / res).toFixed(2)} s`;

/** The Audio row (null: the timeline has no audio). */
export function useAudioRow(input: PinnedRowsInput): PinnedRow | null {
  const { asset, target, tpf, viewport, report } = input;
  const audio = asset.audio;
  const snap = useAudioFiles();
  const entry = audio && snap ? snap.files.find((f) => f.file === audio.file) : undefined;
  const peaks = usePeaks(audio?.file ?? null, entry?.mtimeMs ?? null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [picker, setPicker] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const volumeDrag = useRef(false);
  const offsetDrag = useRef<{
    pointer: number;
    x0: number;
    offset0: number;
    started: boolean;
  } | null>(null);

  const apply = useCallback(
    (ops: Parameters<NonNullable<typeof target>['apply']>[0], label: string) => {
      if (target) report(target.apply(ops, label));
    },
    [target, report],
  );

  // a drag in progress when the row goes away (Remove audio by a command, undo): drop it
  useEffect(
    () => () => {
      if (offsetDrag.current?.started) target?.cancel();
      offsetDrag.current = null;
    },
    [target],
  );

  if (!audio) return null;

  const res = asset.tickResolution;
  const offset = audioOffset(asset);
  const status = audioRowStatus({
    file: audio.file,
    listed: snap !== null,
    exists: entry !== undefined,
    peaks: peaks.state === 'ready' ? { state: 'ready' } : peaks,
    output: input.audio,
  } satisfies AudioRowStatusInput);
  const wave = peaks.state === 'ready' ? peaks.peaks : null;
  const muted = input.audio?.muted === true;
  const name = audioName(audio.file);

  const openMenu = (x: number, y: number) => {
    input.onSelect();
    setMenu({ x, y });
  };

  // ---- label side ---------------------------------------------------------------------------
  const label = (
    <>
      <AudioLabel
        name={name}
        status={status}
        muted={muted}
        canMute={input.canMute}
        selected={input.selected}
        onSelect={input.onSelect}
        onMute={input.onMute}
        onMenu={openMenu}
      />
      {menu && (
        <Menu
          items={[
            {
              id: 'replace',
              label: 'Replace audio…',
              testId: 'timeline-audio-menu-replace',
              ...(target ? {} : { enabled: false, reason: 'Read-only here' }),
            },
            {
              id: 'remove',
              label: 'Remove audio',
              testId: 'timeline-audio-menu-remove',
              ...(target ? {} : { enabled: false, reason: 'Read-only here' }),
            },
          ]}
          x={menu.x}
          y={menu.y}
          aria-label="Audio row actions"
          testId="timeline-audio-menu"
          onRun={(id) => {
            const m = menu;
            setMenu(null);
            if (id === 'remove') apply(setAudioOps(asset, null), 'Remove audio');
            else setPicker(pointRect(m.x, m.y));
          }}
          onClose={(refocus) => {
            setMenu(null);
            if (refocus) input.focusPanel?.();
          }}
        />
      )}
      {picker && (
        <AudioFilePicker
          anchor={picker}
          snap={snap}
          current={audio.file}
          onPick={(file) => {
            setPicker(null);
            apply(setAudioOps(asset, file), 'Replace audio');
          }}
          onClose={(refocus) => {
            setPicker(null);
            if (refocus) input.focusPanel?.();
          }}
        />
      )}
    </>
  );

  // ---- lane side ----------------------------------------------------------------------------
  const draw = (
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    t: Parameters<Parameters<typeof TimelineCanvas>[0]['draw']>[3],
  ) => {
    ctx.fillStyle = t.laneAlt;
    ctx.fillRect(0, 0, w, h);
    if (wave)
      drawWaveform(ctx, wave, {
        viewport,
        tickResolution: res,
        offset,
        w,
        h,
        color: status.tone === 'error' ? t.invalid : (t.wave ?? t.clipEdge),
      });
    if (asset.tempo)
      drawLaneGrid(ctx, w, h, t, viewport, laneGridLines(viewport, w, asset.tempo, res));
    drawEndLine(ctx, t, tickToX(viewport, asset.duration), w, h);
    // the audio's own start (second 0), so a negative offset (skipped intro) and a late start show
    const x0 = Math.round(tickToX(viewport, offset));
    if (x0 >= 0 && x0 < w) {
      ctx.fillStyle = t.marker;
      ctx.fillRect(x0, 0, t.lineW, h);
    }
  };

  const onLaneDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    input.onSelect();
    if (!target) return;
    offsetDrag.current = { pointer: e.pointerId, x0: e.clientX, offset0: offset, started: false };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onLaneMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = offsetDrag.current;
    if (!d || d.pointer !== e.pointerId || !target) return;
    const dx = e.clientX - d.x0;
    if (!d.started) {
      if (Math.abs(dx) < 3) return;
      if (!target.begin('Audio offset')) return void (offsetDrag.current = null);
      d.started = true;
    }
    const next = dragOffset(d.offset0, dx, viewport.pxPerTick, snapTargetFor(asset, tpf));
    report(target.replace(audioOffsetOps(asset, next)));
  };
  const endLaneDrag = (e: PointerEvent<HTMLDivElement>, commit: boolean) => {
    const d = offsetDrag.current;
    if (!d || d.pointer !== e.pointerId) return;
    offsetDrag.current = null;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    if (!d.started || !target) return;
    if (commit) report(target.commit());
    else target.cancel();
  };

  const lane = (
    <div
      className="rr-tl-audio-lane"
      data-testid="timeline-audio-lane"
      data-tone={status.tone}
      data-offset={offset}
      onPointerDown={onLaneDown}
      onPointerMove={onLaneMove}
      onPointerUp={(e) => endLaneDrag(e, true)}
      onPointerCancel={(e) => endLaneDrag(e, false)}
      onContextMenu={(e) => {
        e.preventDefault();
        openMenu(e.clientX, e.clientY);
      }}
    >
      <TimelineCanvas draw={draw} testId="timeline-audio-canvas" />
    </div>
  );

  // ---- detail section -----------------------------------------------------------------------
  const volume = audioVolume(asset);
  const length = wave ? peaksSeconds(wave) : null;
  const lengthText =
    length === null
      ? '—'
      : `${length.toFixed(2)} s · ends f${Math.round(audioEndTick(wave!, offset, res) / tpf)}`;
  const detail = input.selected ? (
    <TimelineDetailSection kind="audio" name={name}>
      <span className="rr-tl-detail-label">Offset</span>
      <NumberField
        label="Audio offset (frames)"
        testId="timeline-audio-offset"
        value={framesText(offset, tpf)}
        step={1}
        precision={2}
        disabled={!target}
        {...input.numberEdit('Audio offset', (doc, v) => audioOffsetFramesOps(doc, v, tpf))}
      />
      <span className="rr-tl-detail-muted" data-testid="timeline-audio-offset-seconds">
        {secondsText(offset, res)}
      </span>
      <span className="rr-tl-detail-label">Volume</span>
      <span className="rr-tl-detail-slot" data-slot="volume">
        <Slider
          label="Audio volume"
          testId="timeline-audio-volume"
          min={0}
          max={1}
          step={0.01}
          typed={false}
          disabled={!target}
          value={volume}
          valueText={(v) => `${Math.round(v * 100)} %`}
          onDragStart={() => {
            volumeDrag.current = !!target?.begin('Audio volume');
          }}
          onChange={(v) => {
            if (!target) return;
            const ops = audioVolumeOps(asset, v);
            if (volumeDrag.current) report(target.replace(ops));
            else apply(ops, 'Audio volume');
          }}
          onDragEnd={() => {
            if (!volumeDrag.current || !target) return;
            volumeDrag.current = false;
            report(target.commit());
          }}
        />
      </span>
      <span className="rr-tl-detail-muted" data-testid="timeline-audio-volume-text">
        {Math.round(volume * 100)} %
      </span>
      <span className="rr-tl-detail-label">Length</span>
      <Tooltip text={lengthText} ifTruncated>
        <span className="rr-truncate rr-tl-detail-text" data-testid="timeline-audio-length">
          {lengthText}
        </span>
      </Tooltip>
    </TimelineDetailSection>
  ) : undefined;

  return {
    id: AUDIO_ROW_ID,
    rows: AUDIO_ROW_ROWS,
    label,
    lane,
    ...(detail ? { detail } : {}),
  };
}
