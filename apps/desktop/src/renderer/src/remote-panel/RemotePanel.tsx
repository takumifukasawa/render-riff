/**
 * F5-7: the Remote panel, the `render-riff/remote` plugin's UI (decision 0042: one panel, a header
 * chip only when something is wrong). Read-only: the connection, the last input and its latency,
 * the input counters and the layout problems (`remote.json`). The output sends `remote.state` at
 * 2 Hz only while this panel is shown (watch.ts); the rows are fixed (model.ts `remoteRows`), so a
 * change of state never moves them. Whether the panel is offered at all while the module is off is
 * the shared panel -> module table (shared/panels.ts `PANEL_MODULES`).
 */
import { useEffect } from 'react';
import { PANEL_IDS } from '../../../shared/panels';
import { useSource } from '../capture/source-store';
import { getEngineClient, subscribeLatest, useEngineEvent } from '../host/engine-client';
import { FieldRow, Section, Tooltip } from '../kit';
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
    </div>
  );
}
