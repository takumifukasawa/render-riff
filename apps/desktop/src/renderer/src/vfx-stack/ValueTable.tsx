/**
 * VX3b2 (plan vfx-expressions.md "VX3: 値の表"): the value table at the bottom of the VFX panel:
 * up to 32 particles of the selected entity as numbers. Closed by default; open it has a fixed
 * height whatever it says, so the stack above never moves. Rows: a particle slot each, dimmed once
 * its particle died; the slot column and the headings stay while the rest scrolls. "Values" leaves
 * only the `Value` columns. Data and polling: value-table.ts; texts: value-table-model.ts.
 */
import { useEffect } from 'react';
import type { VfxSampleRow } from '../../../shared/api/methods-vfx';
import { Button, ScrollArea, Section, Segmented, Toggle, Tooltip } from '../kit';
import type { VfxLiveTarget } from './live';
import {
  reselectValueTable,
  setFrozenValueTable,
  setOnlyValuesValueTable,
  setOpenValueTable,
  setTargetValueTable,
  useValueTable,
  type ValueTableStore,
} from './value-table';
import {
  cellText,
  isBadNumber,
  stateForTarget,
  valueColumns,
  valueTableStatus,
  type ValueColumn,
} from './value-table-model';
import './value-table.css';

const SHOWN = ['all', 'values'] as const;

function Row({ row, columns }: { row: VfxSampleRow; columns: readonly ValueColumn[] }) {
  return (
    <tr data-testid="vfx-table-row" data-slot-index={row.slot} data-state={row.state}>
      <th scope="row">{row.slot}</th>
      {columns.map((c) => (
        <td key={c.key} data-column={c.key}>
          {row.state !== 'empty' &&
            c.read(row).map((v, i) => (
              <span
                key={i}
                className="rr-vfx-table-num"
                data-bad={isBadNumber(v) || undefined}
                data-none={v === null || undefined}
              >
                {cellText(v)}
              </span>
            ))}
        </td>
      ))}
    </tr>
  );
}

export type ValueTableProps = {
  t: ValueTableStore;
  /** The selected entity when it runs the shown effect. */
  target: VfxLiveTarget | null;
  /** The shown effect and how many entities run it. */
  effect: string | null;
  users: number;
};

export function ValueTable({ t, target, effect, users }: ValueTableProps) {
  const entity = target?.entity ?? null;
  const name = target?.name ?? null;
  useEffect(
    () => setTargetValueTable(t, entity !== null && name !== null ? { entity, name } : null),
    [t, entity, name],
  );
  const st = stateForTarget(useValueTable(t), target);
  const { table } = st;
  const status = valueTableStatus(st, effect, users);
  const hasValues = (table?.columns.length ?? 0) > 0;
  const columns = table ? valueColumns(table.columns, st.onlyValues) : [];
  return (
    <div className="rr-vfx-table" data-testid="vfx-table">
      <Section
        title="Particle values"
        headTestId="vfx-table-open"
        open={st.open}
        onOpenChange={(o) => setOpenValueTable(t, o)}
      >
        {st.open && (
          <>
            <div className="rr-vfx-table-bar">
              <Segmented
                aria-label="Columns"
                options={SHOWN}
                value={st.onlyValues && (hasValues || !table) ? 'values' : 'all'}
                label={(v) => (v === 'all' ? 'All' : 'Values')}
                title={(v) =>
                  v === 'all'
                    ? 'Every column'
                    : 'Only the results of the Value modules (local.<name>)'
                }
                testId={(v) => `vfx-table-show-${v}`}
                disabled={table !== null && !hasValues}
                onPick={(v) => setOnlyValuesValueTable(t, v === 'values')}
              />
              <Toggle
                checked={st.frozen}
                disabled={!table}
                data-testid="vfx-table-freeze"
                onChange={(on) => setFrozenValueTable(t, on)}
              >
                Freeze
              </Toggle>
              {/* a box of its own: a disabled button is wrapped by its tooltip */}
              <span className="rr-vfx-table-reselect">
                <Button
                  data-testid="vfx-table-reselect"
                  tip="Spread the rows over the particles alive now"
                  disabled={!table || st.frozen || !st.linked}
                  onClick={() => reselectValueTable(t)}
                >
                  Reselect
                </Button>
              </span>
            </div>
            <div
              className="rr-vfx-table-status"
              data-testid="vfx-table-status"
              data-tone={status.tone}
              data-frozen={st.frozen || undefined}
            >
              {st.frozen && <span className="rr-tag shrink-0">Frozen</span>}
              <Tooltip text={status.text} ifTruncated>
                <span className="rr-truncate">{status.text}</span>
              </Tooltip>
            </div>
            <ScrollArea axis="both" className="rr-vfx-table-scroll" data-testid="vfx-table-scroll">
              {table ? (
                <table aria-label={`Particles of ${table.entity}`}>
                  <thead>
                    <tr>
                      <th scope="col">
                        slot<span className="rr-vfx-table-sub">&nbsp;</span>
                      </th>
                      {columns.map((c) => (
                        <Tooltip key={c.key} text={c.tip}>
                          <th scope="col" data-column={c.key}>
                            {c.label}
                            <span className="rr-vfx-table-sub">{c.sub || '\u00a0'}</span>
                          </th>
                        </Tooltip>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {table.rows.map((r) => (
                      <Row key={r.slot} row={r} columns={columns} />
                    ))}
                  </tbody>
                </table>
              ) : (
                // the whole text: the line above cuts a long reason off
                <p className="rr-vfx-table-why" data-testid="vfx-table-why">
                  {status.text}
                </p>
              )}
            </ScrollArea>
          </>
        )}
      </Section>
    </div>
  );
}
