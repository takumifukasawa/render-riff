// Operator-layer switcher for the editable functions (T309): a <select> grouped by function group
// (stage-1 acceleration, each VFX lane's update, ...) with a mark on functions that have unsaved
// edits. The list comes from the registry, so a newly registered function shows up by itself.
import type { EditableFunction } from './registry';
import { functionPath } from './registry';

export interface FunctionSwitcherProps {
  functions: readonly EditableFunction[];
  activeId: string;
  /** Ids with unsaved edits. */
  dirtyIds: readonly string[];
  onSelect: (id: string) => void;
}

export function FunctionSwitcher({
  functions,
  activeId,
  dirtyIds,
  onSelect,
}: FunctionSwitcherProps) {
  const groups = [...new Set(functions.map((f) => f.group))];
  const active = functions.find((f) => f.id === activeId);
  return (
    <label className="flex items-center gap-1" data-slot="function-switcher">
      Function
      <select
        aria-label="Editable function"
        className="rounded bg-neutral-800 px-1 py-0.5"
        value={activeId}
        title={`${active ? functionPath(active) : ''} (Cmd/Ctrl+Shift+F: next)`}
        onChange={(e) => onSelect(e.target.value)}
      >
        {groups.map((g) => (
          <optgroup key={g} label={g}>
            {functions
              .filter((f) => f.group === g)
              .map((f) => (
                <option key={f.id} value={f.id}>
                  {dirtyIds.includes(f.id) ? '● ' : ''}
                  {f.label}
                </option>
              ))}
          </optgroup>
        ))}
      </select>
    </label>
  );
}
