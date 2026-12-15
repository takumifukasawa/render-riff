/**
 * Rows pinned above the scrolled track list (CA0 seam, decision 0037 §2.2 / §2.3): the Audio row
 * sits at the top while the timeline has `audio`, at a fixed height (3 track rows, U5), with its
 * label on the track-list side and its lane (waveform, offset drag) under the ruler. The track list
 * and the lanes below them keep their own scroll. CA0: no row is pinned, so nothing is drawn.
 */
import type { CSSProperties, ReactNode } from 'react';
import type { TimelineAsset } from '@render-riff/timeline';
import type { EditTarget } from './edit-target';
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
};

const NONE: readonly PinnedRow[] = [];

/** The rows to pin (a hook: the audio row keeps session state, e.g. Mute). CA0: none. */
export const usePinnedRows: (input: PinnedRowsInput) => readonly PinnedRow[] = () => NONE;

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
