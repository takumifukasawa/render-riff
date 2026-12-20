/**
 * TimelineModeToggle (CE-kit, decision 0033 U1): the "Dope | Curves" pair of the Timeline panel.
 * Two kit Buttons in one group; `aria-pressed` marks the current view. A click on the current
 * view reports nothing (the toggle keeps selection, playhead and zoom, so a no-op must not run).
 */
import { Button } from './Button';

export type TimelineMode = 'dope' | 'curves';

export type TimelineModeToggleProps = {
  mode: TimelineMode;
  onMode: (mode: TimelineMode) => void;
  disabled?: boolean;
  testId?: string;
};

const MODES: { id: TimelineMode; label: string; tip: string }[] = [
  { id: 'dope', label: 'Dope', tip: 'Dope sheet: clips and keys' },
  { id: 'curves', label: 'Curves', tip: 'Curve editor: values over time' },
];

export function TimelineModeToggle({ mode, onMode, disabled, testId }: TimelineModeToggleProps) {
  return (
    <div role="group" aria-label="Timeline view" className="rr-tl-mode" data-testid={testId}>
      {MODES.map((m) => (
        <Button
          key={m.id}
          size="sm"
          tip={m.tip}
          data-mode={m.id}
          aria-pressed={mode === m.id}
          disabled={disabled}
          onClick={() => {
            if (mode !== m.id) onMode(m.id);
          }}
        >
          {m.label}
        </Button>
      ))}
    </div>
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

const UNITS: { id: TimeUnit; label: string; tip: string }[] = [
  { id: 'frames', label: 'Frames', tip: 'Ruler and snap in display frames' },
  { id: 'beats', label: 'Beats', tip: 'Ruler in bars and beats, snap to a quarter beat' },
];

/**
 * TimelineUnitToggle (CA0, decision 0037 §4.3): the "Frames | Beats" pair of the Timeline toolbar,
 * one switch for the ruler unit and the snap target. Same look and rules as `TimelineModeToggle`
 * (fixed width, `aria-pressed` on the current unit, a click on it reports nothing); enabled only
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
    <div role="group" aria-label="Time unit" className="rr-tl-mode" data-testid={testId}>
      {UNITS.map((u) => (
        <Button
          key={u.id}
          size="sm"
          tip={disabled && disabledTip && u.id === 'beats' ? disabledTip : u.tip}
          data-unit={u.id}
          aria-pressed={unit === u.id}
          disabled={disabled}
          onClick={() => {
            if (unit !== u.id) onUnit(u.id);
          }}
        >
          {u.label}
        </Button>
      ))}
    </div>
  );
}
