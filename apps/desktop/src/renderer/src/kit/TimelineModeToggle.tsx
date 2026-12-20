/**
 * TimelineModeToggle (CE-kit, decision 0033 U1): the "Dope | Curves" pair of the Timeline panel.
 * Inside it is vernia-ui's Segmented (K5): a radiogroup of two radio buttons, `aria-checked` marks
 * the current view. A click on the current view reports nothing (the toggle keeps selection,
 * playhead and zoom, so a no-op must not run). vernia-ui's items take no pass-through props, so the
 * buttons are tagged `data-mode` / `data-unit` here (the selectors of the specs). A tooltip per item
 * is not possible, so one Tooltip on the pair names both.
 */
import { useLayoutEffect, useRef } from 'react';
import { Segmented } from 'vernia-ui';
import { Tooltip } from './Tooltip';

/** The pair: a wrapper (test id, layout) over Segmented, its buttons tagged `data-<attr>=<id>`. */
function SegmentedPair<T extends string>(p: {
  label: string;
  attr: 'data-mode' | 'data-unit';
  items: readonly { id: T; label: string }[];
  value: T;
  onChange: (id: T) => void;
  disabled?: boolean;
  tip: string;
  testId?: string;
}) {
  const host = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    host.current?.querySelectorAll<HTMLElement>('button').forEach((b, i) => {
      const id = p.items[i]?.id;
      if (id !== undefined) b.setAttribute(p.attr, id);
    });
  });
  return (
    <Tooltip text={p.tip}>
      <span ref={host} className="rr-tl-mode" data-testid={p.testId}>
        <Segmented
          aria-label={p.label}
          items={p.items}
          value={p.value}
          disabled={p.disabled}
          onChange={(id) => {
            if (id !== p.value) p.onChange(id as T);
          }}
        />
      </span>
    </Tooltip>
  );
}

export type TimelineMode = 'dope' | 'curves';

export type TimelineModeToggleProps = {
  mode: TimelineMode;
  onMode: (mode: TimelineMode) => void;
  disabled?: boolean;
  testId?: string;
};

const MODES: { id: TimelineMode; label: string }[] = [
  { id: 'dope', label: 'Dope' },
  { id: 'curves', label: 'Curves' },
];

export function TimelineModeToggle({ mode, onMode, disabled, testId }: TimelineModeToggleProps) {
  return (
    <SegmentedPair
      label="Timeline view"
      attr="data-mode"
      items={MODES}
      value={mode}
      onChange={onMode}
      disabled={disabled}
      tip="Dope sheet: clips and keys | Curve editor: values over time"
      testId={testId}
    />
  );
}

/** The time unit of the ruler and the editing snap (decision 0037 §4.3). */
export type TimeUnit = 'frames' | 'beats';

export type TimelineUnitToggleProps = {
  unit: TimeUnit;
  onUnit: (unit: TimeUnit) => void;
  /** Disabled (no tempo): both buttons, `disabledTip` on Beats says why. */
  disabled?: boolean;
  disabledTip?: string;
  testId?: string;
};

const UNITS: { id: TimeUnit; label: string }[] = [
  { id: 'frames', label: 'Frames' },
  { id: 'beats', label: 'Beats' },
];

/**
 * TimelineUnitToggle (CA0, decision 0037 §4.3): the "Frames | Beats" pair of the Timeline toolbar,
 * one switch for the ruler unit and the snap target. Same look and rules as `TimelineModeToggle`
 * (`aria-checked` on the current unit, a click on it reports nothing); enabled only
 * while the timeline has a tempo.
 */
export function TimelineUnitToggle({
  unit,
  onUnit,
  disabled,
  disabledTip,
  testId,
}: TimelineUnitToggleProps) {
  return (
    <SegmentedPair
      label="Time unit"
      attr="data-unit"
      items={UNITS}
      value={unit}
      onChange={onUnit}
      disabled={disabled}
      tip={
        disabled && disabledTip
          ? disabledTip
          : 'Frames: ruler and snap in display frames | Beats: bars and beats, snap to a quarter beat'
      }
      testId={testId}
    />
  );
}
