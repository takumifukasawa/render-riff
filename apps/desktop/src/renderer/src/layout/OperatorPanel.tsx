import type { ApplySample } from '../live/apply-metrics';
import { readoutRows } from '../live/apply-stages';
import { MidiPanel } from '../midi/MidiPanel';
import { PRESETS } from '../look/presets';
import { OutputPlacementControl } from '../ui/OutputPlacementControl';
import { MonitorControl } from '../ui/MonitorControl';
import { RenderResolutionControl } from '../ui/RenderResolutionControl';
import { PostControl } from '../ui/PostControl';
import { GradeControl } from '../ui/GradeControl';
import { FailureControl } from '../ui/FailureControl';
import { TimingsControl } from '../ui/TimingsControl';
import { FunctionSwitcher, type FunctionSwitcherProps } from '../editor/functions/FunctionSwitcher';
import type { LayoutMode } from './shortcuts';

export interface OperatorPanelProps {
  presetId: string;
  onPreset: (id: string) => void;
  mode: LayoutMode;
  onToggleLayout: () => void;
  /** Apply timing samples, oldest first. */
  samples?: readonly ApplySample[];
  /** Capture debug view (Cmd/Ctrl+Shift+D). */
  debugOpen?: boolean;
  onToggleDebug?: () => void;
  /** Editable-function switcher (T309); omitted = not shown. */
  functionSwitcher?: FunctionSwitcherProps;
}

/** Last sample + median/p95 per stage (continuous edits). ms. */
function MetricsReadout({ samples }: { samples: readonly ApplySample[] }) {
  if (samples.length === 0) {
    return (
      <span className="ml-auto opacity-60" data-slot="metrics">
        apply: no samples yet
      </span>
    );
  }
  const rows = readoutRows(samples);
  return (
    <span
      className="ml-auto flex flex-wrap items-center gap-3 font-mono opacity-80"
      data-slot="metrics"
      title="Apply -> first frame (ms). last | median / p95 over continuous edits"
    >
      {rows.map((r) => (
        <span key={r.stage} data-stage={r.stage}>
          {r.stage} {r.last} | {r.median}/{r.p95}
        </span>
      ))}
      <span className="opacity-60">n={rows[0]?.count ?? 0}</span>
    </span>
  );
}

/** Operator-only controls (Tailwind). Never shown on the projection. */
export function OperatorPanel({
  presetId,
  onPreset,
  mode,
  onToggleLayout,
  samples = [],
  debugOpen = false,
  onToggleDebug,
  functionSwitcher,
}: OperatorPanelProps) {
  return (
    <div className="border-vj-panel-border bg-vj-panel text-vj-panel-fg flex flex-wrap items-center gap-x-3 gap-y-1 border-t px-3 py-1 text-xs">
      {functionSwitcher && <FunctionSwitcher {...functionSwitcher} />}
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
      {onToggleDebug && (
        <button
          type="button"
          className="rounded bg-neutral-800 px-2 py-0.5"
          aria-pressed={debugOpen}
          title="Capture debug view (Cmd/Ctrl+Shift+D)"
          onClick={onToggleDebug}
        >
          Capture debug: {debugOpen ? 'on' : 'off'}
        </button>
      )}
      <RenderResolutionControl />
      <PostControl />
      <TimingsControl />
      <GradeControl />
      <FailureControl />
      <MonitorControl />
      <OutputPlacementControl />
      <MidiPanel />
      <MetricsReadout samples={samples} />
    </div>
  );
}
