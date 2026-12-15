/**
 * TB7c (decision 0029 §7): the Timeline panel's first toolbar row: the timeline Select and New
 * timeline (`head`, from the panel), the transport (start, step back, play / pause, step forward,
 * end), the playhead readout in display frames (seconds in the tooltip; the text is written by
 * the panel's playhead loop through `readoutRef`), the Edit Preview toggle and a note (a file no
 * director uses has no Preview; a refusal; why Record is suspended). TBR4 (decision 0031 D9): the
 * Record button after Preview (red while on, `aria-pressed`).
 */
import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { Button, IconButton, Toggle, Tooltip } from '../kit';

const GLYPH = { width: 10, height: 10, viewBox: '0 0 10 10', fill: 'currentColor' } as const;

const ICONS = {
  start: <path d="M1 1h1.5v8H1zM9 1v8L3 5z" />,
  back: <path d="M5 1v8L1 5zM9 1v8L5 5z" />,
  play: <path d="M2 1v8l7-4z" />,
  pause: <path d="M2 1h2.2v8H2zM5.8 1H8v8H5.8z" />,
  forward: <path d="M1 1v8l4-4zM5 1v8l4-4z" />,
  end: <path d="M1 1v8l6-4zM7.5 1H9v8H7.5z" />,
  prevKey: <path d="M0.5 1h1.2v8H0.5zM6 1.5 9 5 6 8.5 3 5z" />,
  nextKey: <path d="M8.3 1h1.2v8H8.3zM4 1.5 7 5 4 8.5 1 5z" />,
};

const Glyph = ({ d }: { d: ReactNode }) => (
  <svg {...GLYPH} aria-hidden="true">
    {d}
  </svg>
);

/** The toolbar's Record button (TBR4). */
export type NavRecord = {
  on: boolean;
  /** Edits write keys now (on and not suspended). */
  active: boolean;
  /** Why Record is suspended while on (null / absent: not). */
  suspended?: string | null;
  /** Why Record cannot be turned on now (null: it can; ignored while on). */
  unavailable: string | null;
  onToggle: () => void;
};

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
  /** UX1 (H7): previous / next key buttons beside the transport (absent: none). */
  keys?: { prev: boolean; next: boolean; onGo: (delta: number) => void } | undefined;
  /** TBR4: the Record button (absent: none, the design reference's plain panel). */
  record?: NavRecord | undefined;
  /**
   * The readout's tooltip (seconds) at the playhead now. RB2 (L10): read when the pointer / focus
   * enters and every TIP_FOLLOW_MS while it stays, so it follows a playing clock.
   */
  readoutTip: () => string;
  note: string | null;
};

/** How often the readout tooltip re-reads the playhead while hovered / focused. */
export const TIP_FOLLOW_MS = 100;

export function TimelineNav({ readoutRef, ...p }: TimelineNavProps) {
  const readTip = useRef(p.readoutTip);
  useEffect(() => {
    readTip.current = p.readoutTip;
  });
  const [tip, setTip] = useState('');
  const follow = useRef(0);
  const stopTip = () => {
    clearInterval(follow.current);
    follow.current = 0;
  };
  const followTip = () => {
    stopTip();
    setTip(readTip.current());
    follow.current = window.setInterval(() => setTip(readTip.current()), TIP_FOLLOW_MS);
  };
  useEffect(() => stopTip, []);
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
      {p.keys && (
        <>
          <IconButton
            size="sm"
            label="Previous key (Mod+[)"
            data-testid="timeline-prev-key"
            disabled={!p.keys.prev}
            onClick={() => p.keys!.onGo(-1)}
          >
            <Glyph d={ICONS.prevKey} />
          </IconButton>
          <IconButton
            size="sm"
            label="Next key (Mod+])"
            data-testid="timeline-next-key"
            disabled={!p.keys.next}
            onClick={() => p.keys!.onGo(1)}
          >
            <Glyph d={ICONS.nextKey} />
          </IconButton>
        </>
      )}
      <Tooltip text={tip}>
        <span
          className="rr-tl-info rr-tl-frame"
          data-testid="timeline-frame"
          ref={readoutRef}
          onMouseEnter={followTip}
          onMouseLeave={stopTip}
          onFocus={followTip}
          onBlur={stopTip}
        >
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
      {p.record && (
        <Button
          size="sm"
          variant={p.record.on ? 'danger' : 'default'}
          aria-pressed={p.record.on}
          data-testid="timeline-record"
          data-active={p.record.active ? '' : undefined}
          disabled={!p.record.on && p.record.unavailable !== null}
          tip={
            p.record.on
              ? p.record.active || !p.record.suspended
                ? 'Record on: edits in the Inspector and Scene view become keys at the playhead (click to stop)'
                : `Record suspended: ${p.record.suspended} (click to stop)`
              : (p.record.unavailable ??
                'Record: edits in the Inspector and Scene view become keys at the playhead')
          }
          onClick={p.record.onToggle}
        >
          <svg {...GLYPH} aria-hidden="true" className="rr-rec-dot">
            <circle cx="5" cy="5" r="4" />
          </svg>
          Rec
        </Button>
      )}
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
