/**
 * Render graph panel (F3-4, f3-render-graph-view.md; Q-F31 (a) table, Q-F32 (a) own panel, Q-F33
 * (a) not in a default layout: Window > Panels / `panel.show {id: 'render-graph'}`, opens as a
 * centre tab). View only (Q-F34 (a)).
 *
 * A table: rows = the output graph's passes in graph order under queue headings, with one cell per
 * view (GPU rolling mean when the view ran the pass, else a dash and the reason); columns = the
 * resources (textures; buffers behind a toggle) with W / R marks and the band from the first write
 * to the last read. Above it the view bands (render size, scale, fps, dynamic resolution and the
 * active rect); below it the selected pass's details and the legend. Data: `store.ts` (describe at
 * 2 Hz only while this panel is shown) + `model.ts` (pure).
 */
import { useEffect, useMemo, type ReactNode } from 'react';
import { execCommand } from '../commands/registry';
import { getWindowCommands } from '../commands/window-commands';
import { getFunctionSessions } from '../editor/functions/app-functions';
import { selectFunctionSessions } from '../editor/functions/sessions';
import { Button, Checkbox, Select, Tooltip } from '../kit';
import { PANEL_IDS } from '../../../shared/panels';
import {
  buildGraphViewModel,
  type GraphViewModel,
  type PassRow,
  type PassViewCell,
  type ResourceColumn,
} from './model';
import { frameDebuggerLink } from './link';
import { pageRenderGraph, pageRenderGraphDeps } from './page';
import {
  connectRenderGraph,
  selectPassRenderGraph,
  setOptionsRenderGraph,
  useRenderGraph,
  type RenderGraphState,
} from './store';
import './render-graph.css';

const DASH = '—';
const ms = (v: number | null) => (v === null ? DASH : v.toFixed(2));

/** Switch the Code tab to a user function and show it (as the Frame Debugger does). */
function openFunction(id: string): void {
  selectFunctionSessions(getFunctionSessions(), id);
  execCommand(getWindowCommands(), 'panel.show', { id: PANEL_IDS.code });
}

function ViewBands(p: { model: GraphViewModel; st: RenderGraphState }) {
  return (
    <div className="rr-rg-bands" data-testid="render-graph-views">
      {p.model.views.map((v) => (
        <div
          key={v.name}
          className="rr-rg-band"
          data-testid="render-graph-view"
          data-view={v.name}
          data-ran={v.ranLastFrame}
          data-dynamic={v.dynamic}
        >
          <span className="font-mono">{v.name}</span>
          <span>
            {v.renderSize} {v.scaleText}
          </span>
          <span className="rr-rg-fps font-mono">
            {v.fps === null ? `${DASH} fps` : `${v.fps.toFixed(0)} fps`}
          </span>
          <span className={`text-vj-panel-fg-muted ${v.dynamic === 'on' ? 'rr-rg-dyn' : ''}`}>
            {v.dynamic === 'on'
              ? `dynamic ${v.activeText ?? ''}`
              : v.dynamic === 'off'
                ? 'dynamic off'
                : ''}
          </span>
          {v.note && <span className="text-vj-panel-fg-muted">{v.note}</span>}
        </div>
      ))}
      {p.st.panic !== 'off' && (
        <span className="text-vj-state-warn-fg" data-testid="render-graph-panic">
          panic {p.st.panic}
          {p.st.panic === 'bypass' ? ': post passes are excluded in every view' : ''}
        </span>
      )}
      {p.st.postFallback && p.st.panic === 'off' && (
        <span className="text-vj-state-warn-fg">post fallback: a post pass failed</span>
      )}
    </div>
  );
}

function ViewCell(p: { cell: PassViewCell; gpu: boolean }) {
  const c = p.cell;
  const text = c.state === 'ran' ? (p.gpu ? ms(c.gpuMs) : DASH) : DASH;
  const cell = (
    <td
      className={`rr-rg-num font-mono ${c.state === 'ran' ? '' : 'text-vj-panel-fg-muted'}`}
      data-testid="render-graph-cell"
      data-view={c.view}
      data-state={c.state}
      data-gpu={c.gpuMs ?? ''}
    >
      {text}
    </td>
  );
  return c.reason ? <Tooltip text={`${c.view}: ${c.reason}`}>{cell}</Tooltip> : cell;
}

function UseCell(p: { row: PassRow; col: ResourceColumn; i: number }) {
  const u = p.row.cells[p.i]!;
  return (
    <td
      className={`rr-rg-use ${u.inSpan ? 'rr-rg-span' : ''}`}
      data-testid="render-graph-use"
      data-resource={p.col.name}
      data-access={u.access ?? ''}
    >
      {u.access ?? ''}
    </td>
  );
}

/** Per-row link (Q-F36 (a)): game view passes only; disabled with the reason otherwise. */
function FrameDebuggerButton(p: { row: PassRow; views: string[]; onOpen: (n: string) => void }) {
  const link = frameDebuggerLink(p.row, p.views);
  return (
    <Button
      className="rr-rg-fd"
      data-testid="render-graph-open-fd"
      data-pass={p.row.name}
      data-reason={link.reason ?? ''}
      tip={link.reason ?? 'Capture a frame and show this pass in the Frame Debugger'}
      disabled={!link.enabled}
      onClick={() => p.onOpen(p.row.name)}
    >
      Frame Debugger
    </Button>
  );
}

function Table(p: {
  model: GraphViewModel;
  selected: string | null;
  onPick: (n: string) => void;
  onOpenInFrameDebugger: (n: string) => void;
}) {
  const m = p.model;
  const views = m.views.map((v) => v.name);
  const span = 2 + views.length + m.columns.length;
  return (
    <table className="rr-rg-table" data-testid="render-graph-table">
      <thead>
        <tr>
          <th className="rr-rg-name">Pass</th>
          {views.map((v) => (
            <th key={v} className="rr-rg-num" data-testid="render-graph-view-col" data-view={v}>
              <Tooltip text={`GPU ms of the pass in view ${v} (16-frame rolling mean)`}>
                <span>{v}</span>
              </Tooltip>
            </th>
          ))}
          <th className="rr-rg-num">
            <Tooltip text="compute/<pass>: once per frame, not part of the per-view time">
              <span>compute</span>
            </Tooltip>
          </th>
          {m.columns.map((c) => (
            <th
              key={c.name}
              className="rr-rg-res"
              data-testid="render-graph-resource"
              data-resource={c.name}
              data-kind={c.kind}
            >
              <Tooltip
                text={`${c.text}; ${c.scope}${c.external ? ', external' : ''}; written by ${c.writers.join(', ') || 'none'}; read by ${c.readers.join(', ') || 'none'}`}
              >
                <span className="rr-rg-res-name">{c.name}</span>
              </Tooltip>
            </th>
          ))}
        </tr>
      </thead>
      {m.groups.map((g, gi) => (
        <tbody key={`${g.queue}-${gi}`} data-queue-group={g.queue}>
          <tr>
            <th className="rr-rg-queue" colSpan={span}>
              {g.queue}
            </th>
          </tr>
          {g.rows.map((r) => (
            <tr
              key={r.name}
              className={p.selected === r.name ? 'rr-rg-selected' : ''}
              data-testid="render-graph-pass"
              data-pass={r.name}
              data-status={r.status ?? ''}
              aria-selected={p.selected === r.name}
            >
              <td className="rr-rg-name">
                <div className="rr-rg-passrow">
                  <Button
                    variant="link"
                    className="rr-rg-passname font-mono"
                    truncate
                    onClick={() => p.onPick(r.name)}
                  >
                    {r.name}
                  </Button>
                  <FrameDebuggerButton row={r} views={views} onOpen={p.onOpenInFrameDebugger} />
                </div>
                {r.place && (
                  <span className="text-vj-panel-fg-muted block" data-testid="render-graph-place">
                    {r.place}
                  </span>
                )}
                {r.status && (
                  <span className="text-vj-state-danger-fg" data-testid="render-graph-pass-status">
                    {' '}
                    ({r.status}
                    {r.statusReason ? `: ${r.statusReason}` : ''})
                  </span>
                )}
                {r.error && (
                  <span className="text-vj-state-danger-fg block" data-testid="render-graph-error">
                    {r.error.text}
                  </span>
                )}
                {r.warnings.map((w) => (
                  <span
                    key={w}
                    className="text-vj-state-warn-fg block"
                    data-testid="render-graph-warning"
                  >
                    {w}
                  </span>
                ))}
              </td>
              {r.views.map((c) => (
                <ViewCell key={c.view} cell={c} gpu={m.timing.gpuAvailable} />
              ))}
              <td className="rr-rg-num text-vj-panel-fg-muted font-mono">
                {r.computeNotInViewTime ? ms(r.computeGpuMs) : ''}
              </td>
              {m.columns.map((c, i) => (
                <UseCell key={c.name} row={r} col={c} i={i} />
              ))}
            </tr>
          ))}
        </tbody>
      ))}
    </table>
  );
}

function Field(p: { label: string; children: ReactNode }) {
  return (
    <div className="rr-rg-field">
      <span className="text-vj-panel-fg-muted">{p.label}</span>
      <span className="min-w-0">{p.children}</span>
    </div>
  );
}

function Details(p: { row: PassRow | null }) {
  const r = p.row;
  if (!r)
    return (
      <div className="text-vj-panel-fg-muted" data-testid="render-graph-details">
        Select a pass for its details.
      </div>
    );
  return (
    <div data-testid="render-graph-details" data-pass={r.name}>
      <Field label="Pass">
        <span className="font-mono">{r.name}</span>
      </Field>
      <Field label="Queue">{r.queue}</Field>
      {r.place && <Field label="Post point">{r.place}</Field>}
      {r.status && <Field label="Status">{r.statusReason ?? r.status}</Field>}
      <Field label="Reads">{r.reads.join(', ') || 'none'}</Field>
      <Field label="Writes">{r.writes.join(', ') || 'none'}</Field>
      <Field label="Phases">{r.phases.join(', ') || 'none'}</Field>
      <Field label="Views">
        {r.views.map((c) => (
          <span key={c.view} className="block" data-testid="render-graph-detail-view">
            {c.view}: {c.state === 'ran' ? `ran, ${ms(c.gpuMs)} ms` : c.reason}
          </span>
        ))}
      </Field>
      {r.error && (
        <Field label="Error">
          <span className="text-vj-state-danger-fg">{r.error.text}</span>
        </Field>
      )}
      <Field label="Source">
        {r.source ? (
          <span>
            {(r.source.files ?? []).map((f) => (
              <span key={f} className="block font-mono" data-testid="render-graph-file">
                {f}
              </span>
            ))}
            {(r.source.shaders ?? []).map((f) => (
              <span key={f.path} className="block font-mono" data-testid="render-graph-shader">
                {f.path} <span className="text-vj-panel-fg-muted">({f.language})</span>
              </span>
            ))}
            {(r.source.functions ?? []).map((id) => (
              <Tooltip key={id} text="Show this function in the Code tab">
                <Button
                  variant="link"
                  className="block font-mono"
                  data-testid="render-graph-fn"
                  onClick={() => openFunction(id)}
                >
                  {id}
                </Button>
              </Tooltip>
            ))}
          </span>
        ) : (
          'not described'
        )}
      </Field>
    </div>
  );
}

export function RenderGraphPanel() {
  const store = pageRenderGraph();
  useEffect(() => connectRenderGraph(store, pageRenderGraphDeps()), [store]);
  const st = useRenderGraph(store);
  const model = useMemo(
    () =>
      st.json
        ? buildGraphViewModel(st.json, {
            ...st.options,
            timings: st.timings ?? undefined,
            rates: st.rates,
          })
        : null,
    [st.json, st.options, st.timings, st.rates],
  );
  const row = model?.rows.find((r) => r.name === st.selected) ?? null;
  const viewOptions = [
    { value: '', label: 'All views' },
    ...(st.json?.views ?? []).map((v) => ({ value: v.name, label: v.name })),
  ];
  return (
    <div
      className="bg-vj-panel text-vj-panel-fg flex h-full min-h-0 flex-col text-xs"
      data-slot="render-graph"
    >
      <div className="border-vj-panel-border flex flex-wrap items-center gap-2 border-b px-2 py-0.5">
        <Select
          testId="render-graph-view-filter"
          aria-label="View"
          tip="Bands and sizes of one view, or of all"
          value={st.options.view ?? ''}
          options={viewOptions}
          onChange={(v) => setOptionsRenderGraph(store, { view: v || null })}
        />
        <Checkbox
          data-testid="render-graph-hide-disabled"
          checked={st.options.hideDisabled}
          onChange={(v) => setOptionsRenderGraph(store, { hideDisabled: v })}
        >
          Hide off / failed
        </Checkbox>
        <Checkbox
          data-testid="render-graph-buffers"
          checked={st.options.showBuffers}
          onChange={(v) => setOptionsRenderGraph(store, { showBuffers: v })}
        >
          Buffers
        </Checkbox>
        {st.notice && (
          <span className="text-vj-state-warn-fg text-vj-xs" data-testid="render-graph-notice">
            {st.notice}
          </span>
        )}
        <span
          className={`text-vj-xs ${st.status === 'error' ? 'text-vj-state-danger-fg' : 'text-vj-panel-fg-muted'}`}
          data-testid="render-graph-status"
          data-status={st.status}
          data-describes={st.describes}
        >
          {st.status === 'error'
            ? st.error
            : st.status === 'empty'
              ? 'The output has no render graph yet.'
              : model
                ? `${model.rows.length} passes, ${model.columns.length} resources. ${
                    model.timing.gpuAvailable
                      ? model.timing.tbdrNote
                      : (model.timing.unavailableReason ?? '')
                  }`
                : 'Waiting for the output…'}
        </span>
      </div>
      {model ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-auto">
          <ViewBands model={model} st={st} />
          {[...model.graphErrors, ...model.looseWarnings].map((t) => (
            <div
              key={t}
              className={`px-2 ${model.graphErrors.includes(t) ? 'text-vj-state-danger-fg' : 'text-vj-state-warn-fg'}`}
              data-testid="render-graph-issue"
            >
              {t}
            </div>
          ))}
          <div className="rr-rg-main">
            <div className="rr-rg-scroll">
              <Table
                model={model}
                selected={st.selected}
                onPick={(n) => selectPassRenderGraph(store, n)}
                onOpenInFrameDebugger={(n) =>
                  void execCommand(getWindowCommands(), 'renderGraph.openInFrameDebugger', {
                    pass: n,
                  })
                }
              />
            </div>
            <div className="rr-rg-side">
              <Details row={row} />
              <ul className="text-vj-panel-fg-muted rr-rg-legend" data-testid="render-graph-legend">
                {model.legend.map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      ) : (
        <div className="text-vj-panel-fg-muted flex flex-1 items-center justify-center p-3">
          The output window's render graph: passes, resources and per-view GPU times.
        </div>
      )}
    </div>
  );
}
