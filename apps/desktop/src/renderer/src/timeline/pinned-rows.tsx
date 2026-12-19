/**
 * Rows pinned above the scrolled track list (CA0 seam, decision 0037 §2.2 / §2.3): the Audio row
 * sits at the top while the timeline has `audio`, at a fixed height (3 track rows, U5), with its
 * label on the track-list side and its lane (waveform, offset drag) under the ruler. The track list
 * and the lanes below them keep their own scroll. CA5: the Audio row (`audio-row.tsx`) is the only
 * pinned row; without `audio` nothing is drawn.
 */
import type { CSSProperties, ReactNode } from 'react';
import type { TimelineAsset } from '@render-riff/timeline';
import type { EditTarget } from './edit-target';
import type { TimelineAudioStatus } from '../host/protocol';
import { useAudioRow } from './audio-row';
import type { NumberEdit } from './TimelineDetail';
import type { Viewport } from './view-model';

export type PinnedRow = {
  id: string;
  /** Height in track rows (constant, so nothing shifts). */
  rows: number;
  /** The track-list side (name, buttons). */
  label: ReactNode;
  /** The lane side, under the ruler. */
  lane: ReactNode;
  /**
   * The detail bar's section while this row is selected (a `TimelineDetailSection`; the audio
   * row: file, offset, volume, length). A key / clip selection's section wins.
   */
  detail?: ReactNode;
};

/** What the panel gives the pinned rows. */
export type PinnedRowsInput = {
  asset: TimelineAsset;
  /** Null: read-only. */
  target: EditTarget | null;
  tpf: number;
  viewport: Viewport;
  report: (problem: string | null) => void;
  /** The detail fields' edit callbacks (a typed value = one undo step, a drag = one transaction). */
  numberEdit: NumberEdit;
  /** `timeline.state` `audio` of the director playing this timeline (absent: no director / no push yet). */
  audio?: TimelineAudioStatus | undefined;
  /** A director plays this timeline, so there is something to mute. */
  canMute: boolean;
  /** Mute / unmute the director's audio (the engine command `timeline.audioMute`). */
  onMute: (muted: boolean) => void;
  /** The pinned row is the panel's selected row (its detail section shows). */
  selected: boolean;
  onSelect: () => void;
  /** Return the focus to the panel (after a menu / picker closed from the keyboard). */
  focusPanel?: () => void;
};

const NONE: readonly PinnedRow[] = [];

/** The rows to pin (a hook: the audio row keeps a menu, a picker and a drag). */
export function usePinnedRows(input: PinnedRowsInput): readonly PinnedRow[] {
  const audio = useAudioRow(input);
  return audio ? [audio] : NONE;
}

/** One side of the pinned rows; nothing at all when no row is pinned. */
export function PinnedRows({ rows, side }: { rows: readonly PinnedRow[]; side: 'label' | 'lane' }) {
  if (rows.length === 0) return null;
  return (
    <div className="rr-tl-pinned" data-testid={`timeline-pinned-${side}`}>
      {rows.map((r) => (
        <div
          key={r.id}
          className="rr-tl-pinned-row"
          data-testid={`timeline-pinned-${side}-${r.id}`}
          style={{ ['--rr-pinned-rows' as string]: r.rows } as CSSProperties}
        >
          {side === 'label' ? r.label : r.lane}
        </div>
      ))}
    </div>
  );
}
