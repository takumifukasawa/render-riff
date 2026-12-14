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
