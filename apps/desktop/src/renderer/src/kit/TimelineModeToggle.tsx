/**
 * TimelineModeToggle (CE-kit, decision 0033 U1): the "Dope | Curves" pair of the Timeline panel.
 * Inside it is vernia-ui's Segmented (K5): a radiogroup of two radio buttons, `aria-checked` marks
 * the current view. A click on the current view reports nothing (the toggle keeps selection,
 * playhead and zoom, so a no-op must not run). Since vernia-ui 0.3.2 each item carries its own
 * `tip` and `data-mode` / `data-unit` (the selectors of the specs).
 */
import { Segmented } from 'vernia-ui';

type PairItem<T extends string> = { id: T; label: string; tip: string };

/** The pair: a wrapper (test id, layout) over Segmented; every item has `data-<attr>=<id>`. */
function SegmentedPair<T extends string>(p: {
  label: string;
  attr: 'data-mode' | 'data-unit';
  items: readonly PairItem<T>[];
  value: T;
  onChange: (id: T) => void;
  disabled?: boolean;
  testId?: string;
}) {
  const items = p.items.map((it) => ({ ...it, [p.attr]: it.id }));
  return (
    <span className="rr-tl-mode" data-testid={p.testId}>
      <Segmented
        aria-label={p.label}
        items={items}
        value={p.value}
        disabled={p.disabled}
        onChange={(id) => {
          if (id !== p.value) p.onChange(id as T);
        }}
      />
    </span>
  );
}

export type TimelineMode = 'dope' | 'curves';

export type TimelineModeToggleProps = {
  mode: TimelineMode;
  onMode: (mode: TimelineMode) => void;
  disabled?: boolean;
  testId?: string;
};

const MODES: PairItem<TimelineMode>[] = [
  { id: 'dope', label: 'Dope', tip: 'Dope sheet: clips and keys' },
  { id: 'curves', label: 'Curves', tip: 'Curve editor: values over time' },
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

const UNITS: PairItem<TimeUnit>[] = [
  { id: 'frames', label: 'Frames', tip: 'Ruler and snap in display frames' },
  { id: 'beats', label: 'Beats', tip: 'Bars and beats, snap to a quarter beat' },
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
      items={UNITS.map((u) =>
        u.id === 'beats' && disabled && disabledTip ? { ...u, tip: disabledTip } : u,
      )}
      value={unit}
      onChange={onUnit}
      disabled={disabled}
      testId={testId}
    />
  );
}
