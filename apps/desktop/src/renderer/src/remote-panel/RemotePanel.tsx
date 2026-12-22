/**
 * F5-7: the Remote panel, the `render-riff/remote` plugin's UI (decision 0042: one panel, a header
 * chip only when something is wrong). The connection, the last input and its latency, the input
 * counters and the layout problems (`remote.json`, also while no phone has it open: F5-R1). F5-R1:
 * the Presets section recalls a `remote.json` preset from the Mac (`remote.preset`, live writes). The output sends `remote.state` at
 * 2 Hz only while this panel is shown (watch.ts); the rows are fixed (model.ts `remoteRows`), so a
 * change of state never moves them. Whether the panel is offered at all while the module is off is
 * the shared panel -> module table (shared/panels.ts `PANEL_MODULES`).
 */
import { useEffect, useState } from 'react';
import { PANEL_IDS } from '../../../shared/panels';
import { useSource } from '../capture/source-store';
import { getEngineClient, subscribeLatest, useEngineEvent } from '../host/engine-client';
import { Button, FieldRow, Section, Tooltip } from '../kit';
import { panelPresence, subscribePanelPresence } from '../shell/panel-presence';
import { remoteRows } from './model';
import { startRemoteWatch } from './watch';

function useRemoteWatch(): void {
  useEffect(
    () =>
      startRemoteWatch({
        shown: () => panelPresence(PANEL_IDS.remote) === 'shown',
        subscribeShown: subscribePanelPresence,
        subscribeLink: (cb) => subscribeLatest('engine.status', cb),
        send: (on) => void getEngineClient().send({ type: 'remote.watch', on }),
      }),
    [],
  );
}

/** What a recall did: `<name>: <n> param(s)` (+ skipped), or why it failed. */
export function presetResultText(
  r:
    | { ok: true; name: string; written: string[]; warnings: string[] }
    | { ok: false; message: string },
): string {
  if (!r.ok) return r.message;
  const n = r.written.length;
  const skipped = r.warnings.length > 0 ? `, ${r.warnings.length} skipped (Console)` : '';
  return `${r.name}: ${n} param${n === 1 ? '' : 's'}${skipped}`;
}

function PresetsSection({ presets }: { presets: readonly string[] }) {
  const [result, setResult] = useState<string | null>(null);
  const recall = (name: string) =>
    void getEngineClient()
      .request('remote.preset', { name })
      .then(
        (r) => setResult(presetResultText(r)),
        (e: unknown) => setResult(`${name}: ${e instanceof Error ? e.message : String(e)}`),
      );
  return (
    <Section title="Presets" testId="remote-presets">
      {presets.length === 0 ? (
        <FieldRow label="Presets" rowKey="presets">
          <Tooltip text="Add presets to remote.json (remote.get describes the format)">
            <span className="rr-readout rr-readout-muted" data-testid="remote-presets-none">
              none
            </span>
          </Tooltip>
        </FieldRow>
      ) : (
        <div className="flex flex-wrap gap-1 px-2 py-1">
          {presets.map((name) => (
            <Button key={name} data-testid={`remote-preset-${name}`} onClick={() => recall(name)}>
              {name}
            </Button>
          ))}
        </div>
      )}
      {result !== null && (
        <div className="rr-readout rr-truncate px-2" data-testid="remote-preset-result">
          {result}
        </div>
      )}
    </Section>
  );
}

export function RemotePanel() {
  useRemoteWatch();
  const state = useEngineEvent('remote.state');
  const stage3 = useEngineEvent('stage3.open');
  const { status: capture } = useSource();
  const rows = remoteRows(state, capture, stage3?.open === true);
  const problems = state?.problems ?? [];
  return (
    <div className="bg-vj-panel text-vj-panel-fg min-h-full text-xs" data-slot="remote">
      <Section title="Remote" testId="remote-status">
        {rows.map((r) => (
          <FieldRow key={r.key} label={r.label} tip={r.tip} rowKey={r.key}>
            <span
              className={`rr-readout rr-truncate${r.muted ? ' rr-readout-muted' : ''}`}
              data-testid={`remote-${r.key}`}
            >
              {r.value}
            </span>
          </FieldRow>
        ))}
      </Section>
      <Section title="Layout" testId="remote-layout">
        {problems.length === 0 ? (
          <FieldRow label="Problems" rowKey="problems">
            <span className="rr-readout rr-readout-muted" data-testid="remote-problems-none">
              none
            </span>
          </FieldRow>
        ) : (
          <ul className="rr-readout" data-testid="remote-problems">
            {problems.map((p) => (
              <li key={p} className="rr-truncate text-vj-state-danger-fg">
                <Tooltip text={p} ifTruncated>
                  <span>{p}</span>
                </Tooltip>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <PresetsSection presets={state?.presets ?? []} />
    </div>
  );
}
