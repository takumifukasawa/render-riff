import { PRESETS } from '../look/presets';
import type { LayoutMode } from './shortcuts';

export interface OperatorPanelProps {
  presetId: string;
  onPreset: (id: string) => void;
  mode: LayoutMode;
  onToggleLayout: () => void;
}

/** Operator-only controls (Tailwind). Never shown on the projection. */
export function OperatorPanel({ presetId, onPreset, mode, onToggleLayout }: OperatorPanelProps) {
  return (
    <div className="border-vj-panel-border bg-vj-panel text-vj-panel-fg flex items-center gap-3 border-t px-3 py-1 text-xs">
      <label className="flex items-center gap-1">
        Preset
        <select
          className="rounded bg-neutral-800 px-1 py-0.5"
          value={presetId}
          onChange={(e) => onPreset(e.target.value)}
        >
          {PRESETS.map((p, i) => (
            <option key={p.id} value={p.id}>
              {i < 9 ? `${i + 1}: ` : ''}
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <button type="button" className="rounded bg-neutral-800 px-2 py-0.5" onClick={onToggleLayout}>
        Layout: {mode}
      </button>
      <span className="ml-auto opacity-60" data-slot="metrics">
        metrics: n/a
      </span>
    </div>
  );
}
