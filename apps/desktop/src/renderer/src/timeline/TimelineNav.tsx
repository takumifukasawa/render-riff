/**
 * TB7c (decision 0029 §7): the Timeline panel's first toolbar row: the timeline Select and New
 * timeline (`head`, from the panel), the transport (start, step back, play / pause, step forward,
 * end), the playhead readout in display frames (seconds in the tooltip; the text is written by
 * the panel's playhead loop through `readoutRef`), the Edit Preview toggle and a note (a file no
 * director uses has no Preview; a refusal).
 */
import type { ReactNode, Ref } from 'react';
import { IconButton, Toggle, Tooltip } from '../kit';

const GLYPH = { width: 10, height: 10, viewBox: '0 0 10 10', fill: 'currentColor' } as const;

const ICONS = {
  start: <path d="M1 1h1.5v8H1zM9 1v8L3 5z" />,
  back: <path d="M5 1v8L1 5zM9 1v8L5 5z" />,
  play: <path d="M2 1v8l7-4z" />,
  pause: <path d="M2 1h2.2v8H2zM5.8 1H8v8H5.8z" />,
  forward: <path d="M1 1v8l4-4zM5 1v8l4-4z" />,
  end: <path d="M1 1v8l6-4zM7.5 1H9v8H7.5z" />,
};

const Glyph = ({ d }: { d: ReactNode }) => (
  <svg {...GLYPH} aria-hidden="true">
    {d}
  </svg>
);

export type TimelineNavProps = {
  head: ReactNode;
  /** The panel follows a director: transport and Preview act (false: a file no director uses). */
  live: boolean;
  playing: boolean;
  previewing: boolean;
  onStart: () => void;
  onStep: (delta: number) => void;
  onPlayPause: () => void;
  onEnd: () => void;
  onPreview: (on: boolean) => void;
  readoutRef: Ref<HTMLSpanElement>;
  readoutTip: string;
  note: string | null;
};

export function TimelineNav({ readoutRef, ...p }: TimelineNavProps) {
  return (
    <div className="rr-tl-toolbar" data-testid="timeline-nav">
      {p.head}
      <IconButton
        size="sm"
        label="Go to start (Home)"
        data-testid="timeline-start"
        onClick={p.onStart}
      >
        <Glyph d={ICONS.start} />
      </IconButton>
      <IconButton
        size="sm"
        label="Step back a frame (Left)"
        data-testid="timeline-step-back"
        onClick={() => p.onStep(-1)}
      >
        <Glyph d={ICONS.back} />
      </IconButton>
      <IconButton
        size="sm"
        label={p.playing ? 'Pause (Space)' : 'Play (Space)'}
        data-testid="timeline-play"
        data-playing={p.playing ? '' : undefined}
        disabled={!p.live}
        onClick={p.onPlayPause}
      >
        <Glyph d={p.playing ? ICONS.pause : ICONS.play} />
      </IconButton>
      <IconButton
        size="sm"
        label="Step forward a frame (Right)"
        data-testid="timeline-step-forward"
        onClick={() => p.onStep(1)}
      >
        <Glyph d={ICONS.forward} />
      </IconButton>
      <IconButton size="sm" label="Go to end (End)" data-testid="timeline-end" onClick={p.onEnd}>
        <Glyph d={ICONS.end} />
      </IconButton>
      <Tooltip text={p.readoutTip}>
        <span className="rr-tl-info rr-tl-frame" data-testid="timeline-frame" ref={readoutRef}>
          0
        </span>
      </Tooltip>
      <Toggle
        checked={p.live && p.previewing}
        disabled={!p.live}
        data-testid="timeline-preview"
        onChange={p.onPreview}
      >
        Preview
      </Toggle>
      {p.note && (
        <Tooltip text={p.note} ifTruncated>
          <span className="rr-truncate rr-tl-info" role="status" data-testid="timeline-note">
            {p.note}
          </span>
        </Tooltip>
      )}
    </div>
  );
}
