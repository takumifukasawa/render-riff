/**
 * The Developer panel (U03, decision 0013; a bottom dock tab of Production, not in Show: "no
 * developer readouts" during a show): the capture debug view toggle (also Cmd/Ctrl+Shift+D and
 * the capture connection chip), GPU timings, apply metrics and failure details. These left the
 * inspector / the old operator row.
 */
import type { ApplySample } from '../live/apply-metrics';
import { readoutRows } from '../live/apply-stages';
import { Group, Row, Toggle } from '../inspector/controls';
import { FailureStatus } from '../ui/FailureControl';
import { TimingsControl } from '../ui/TimingsControl';
import { Tooltip } from '../kit';

export type DeveloperPanelProps = {
  /** Capture debug view (Cmd/Ctrl+Shift+D). */
  debugOpen: boolean;
  onToggleDebug: () => void;
  /** Apply timing samples, oldest first. */
  samples: readonly ApplySample[];
};

/** Last sample + median / p95 per stage (continuous edits). ms. */
function MetricsReadout({ samples }: { samples: readonly ApplySample[] }) {
  if (samples.length === 0)
    return (
      <div className="text-vj-panel-fg-muted px-2 text-xs" data-slot="metrics">
        apply: no samples yet
      </div>
    );
  const rows = readoutRows(samples);
  return (
    <Tooltip text="Apply -> first frame (ms). last | median / p95 over continuous edits">
      <div className="text-vj-panel-fg flex flex-col px-2 font-mono text-xs" data-slot="metrics">
        {rows.map((r) => (
          <span key={r.stage} data-stage={r.stage}>
            {r.stage} {r.last} | {r.median}/{r.p95}
          </span>
        ))}
        <span className="text-vj-panel-fg-muted">n={rows[0]?.count ?? 0}</span>
      </div>
    </Tooltip>
  );
}

export function DeveloperPanel({ debugOpen, onToggleDebug, samples }: DeveloperPanelProps) {
  return (
    <div
      className="bg-vj-panel text-vj-panel-fg flex min-h-full flex-wrap content-start text-xs"
      data-slot="developer"
    >
      <Group title="Capture" testId="developer-capture">
        <Row label="Debug view">
          <Toggle
            on={debugOpen}
            testId="developer-capture-debug"
            title="Capture debug view in the output window (Cmd/Ctrl+Shift+D)"
            onClick={onToggleDebug}
          >
            {debugOpen ? 'on' : 'off'}
          </Toggle>
        </Row>
      </Group>
      <Group title="Failures" testId="developer-failures">
        <div className="px-2">
          <FailureStatus />
        </div>
      </Group>
      <Group title="Apply metrics" testId="developer-metrics">
        <MetricsReadout samples={samples} />
      </Group>
      <Group title="GPU timings" testId="developer-timings">
        <TimingsControl />
      </Group>
    </div>
  );
}
