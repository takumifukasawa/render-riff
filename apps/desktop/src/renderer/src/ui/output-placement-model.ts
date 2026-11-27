// Output placement picker model (T412): choice <-> <select> value, option labels, status line.
import type {
  DisplayChoice,
  PlacementChoice,
  PlacementState,
} from '../../../shared/output-placement';

export function choiceToValue(c: PlacementChoice): string {
  return c.kind === 'display' ? `display:${c.index}` : c.kind;
}

export function valueToChoice(v: string): PlacementChoice {
  if (v === 'external') return { kind: 'external' };
  const m = /^display:(\d+)$/.exec(v);
  if (m) return { kind: 'display', index: Number(m[1]) };
  return { kind: 'beside' };
}

export function displayOptionLabel(d: DisplayChoice): string {
  return `Display ${d.index + 1}: ${d.label} ${d.width}x${d.height}${d.primary ? ' (primary)' : ''}`;
}

export function placementOptions(
  displays: readonly DisplayChoice[],
): Array<{ value: string; label: string }> {
  return [
    { value: 'beside', label: 'Beside the editor' },
    { value: 'external', label: 'External display (if present)' },
    ...displays.map((d) => ({ value: `display:${d.index}`, label: displayOptionLabel(d) })),
  ];
}

export function placementStatus(s: PlacementState): string {
  if (s.background) return 'background mode: stays off-screen';
  if (s.target === 'display') return `on display ${(s.displayIndex ?? 0) + 1}`;
  return s.fellBack ? 'beside the editor (chosen display not available)' : 'beside the editor';
}
