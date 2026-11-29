/**
 * Frame Debugger panel (D401, decision 0015 Q62-Q65; UE5 / Unity style): Capture records ONE
 * frame of the game view on the output side; the panel lists its passes by queue, shows the
 * snapshot after the selected pass (HDR, exposure / tonemap for display only, raw float RGBA
 * under the mouse, NaN / Inf in red; G-buffer channels for G-buffer writers) and the pass details
 * (GPU time, resources, counters, blend / depth state, shader source; a user function is a link
 * that switches the Code tab to it).
 *
 * Two places, same data (frame-debugger/store.ts): the bottom panel (`frame-debugger`, Production)
 * and "Open large" = the centre tab (`frame-debugger-view`, next to Code / Scene view).
 */
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import type { CapturePass, CaptureSnapshot, GraphCapture } from '@render-riff/render-graph';
import { execCommand } from '../commands/registry';
import { getWindowCommands } from '../commands/window-commands';
import { getFunctionSessions } from '../editor/functions/app-functions';
import { selectFunctionSessions } from '../editor/functions/sessions';
import { getEngineClient } from '../host/engine-client';
import { buttonClass, FIELD_CLASS, RANGE_CLASS } from '../inspector/controls';
import { PANEL_IDS } from '../../../shared/panels';
import {
  CHANNEL_LABELS,
  bytesText,
  countersText,
  decodeChannel,
  formatValue,
  groupByQueue,
  passChannels,
  pixelOf,
  renderChannel,
  resourceText,
  texelAt,
  type Channel,
} from './model';
import {
  captureFrameDebugger,
  fullSizeFrameDebugger,
  getFrameDebugger,
  selectPassFrameDebugger,
  setChannelFrameDebugger,
  setDisplayFrameDebugger,
  shownSnapshot,
  useFrameDebugger,
  type FrameDebuggerStore,
} from './store';

function pageStore(): FrameDebuggerStore {
  return getFrameDebugger((req) => getEngineClient().request('frameDebugger.capture', req));
}

const ms = (v: number | null) => (v === null ? '-' : `${v.toFixed(3)} ms`);

function PassList(p: {
  capture: GraphCapture;
  selected: number | null;
  onPick: (i: number) => void;
}) {
  return (
    <div className="flex min-h-0 flex-col overflow-y-auto" data-testid="frame-debugger-passes">
      {groupByQueue(p.capture).map((g, gi) => (
        <div key={`${g.queue}-${gi}`} data-queue-group={g.queue}>
          <div className="text-vj-panel-fg-muted bg-vj-panel-header sticky top-0 px-2 py-0.5 text-[11px] uppercase">
            {g.queue}
          </div>
          {g.passes.map((pass) => (
            <button
              type="button"
              key={pass.name}
              data-testid="frame-debugger-pass"
              data-pass={pass.name}
              data-queue={pass.queue}
              aria-pressed={p.selected === pass.index}
              onClick={() => p.onPick(pass.index)}
              className={`flex min-h-7 w-full items-center justify-between gap-2 px-2 text-left text-xs ${
                p.selected === pass.index
                  ? 'bg-vj-control-on text-white'
                  : 'text-vj-panel-fg hover:bg-vj-control-bg'
              }`}
              title={countersText(pass)}
            >
              <span className="truncate">
                {pass.name}
                {pass.error ? ' (failed)' : ''}
              </span>
              <span className="shrink-0 font-mono text-[11px]">
                {pass.gpuMs === null ? '' : pass.gpuMs.toFixed(2)}
              </span>
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

function Readout(p: {
  channel: Channel;
  values: number[] | null;
  at: { x: number; y: number } | null;
}) {
  return (
    <div
      className="text-vj-panel-fg flex min-h-7 flex-wrap items-center gap-x-2 px-2 font-mono text-xs"
      data-testid="frame-debugger-readout"
      data-values={
        p.values ? JSON.stringify(p.values.map((v) => (Number.isFinite(v) ? v : String(v)))) : ''
      }
      data-pixel={p.at ? `${p.at.x},${p.at.y}` : ''}
    >
      {p.values && p.at ? (
        <>
          <span className="text-vj-panel-fg-muted">
            {p.at.x},{p.at.y}
          </span>
          {p.values.map((v, i) => {
            const f = formatValue(v);
            return (
              <span key={i} className={f.bad ? 'text-red-400' : ''} data-bad={f.bad || undefined}>
                {f.text}
              </span>
            );
          })}
        </>
      ) : (
        <span className="text-vj-panel-fg-muted">
          {p.channel === 'color' ? 'raw RGBA' : CHANNEL_LABELS[p.channel]} under the mouse
        </span>
      )}
    </div>
  );
}

function Preview(p: {
  store: FrameDebuggerStore;
  snapshot: CaptureSnapshot | null;
  pass: CapturePass | null;
  capture: GraphCapture | null;
}) {
  const st = useFrameDebugger(p.store);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState<{ snap: CaptureSnapshot; x: number; y: number } | null>(null);
  const s = p.snapshot;
  useEffect(() => {
    const c = canvas.current;
    if (!c || !s) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const px = renderChannel(s, st.channel, st.display);
    ctx.putImageData(new ImageData(px as Uint8ClampedArray<ArrayBuffer>, s.width, s.height), 0, 0);
  }, [s, st.channel, st.display]);
  // a new snapshot (pass / channel / capture) drops the old pointer position
  const at = hover && hover.snap === s ? { x: hover.x, y: hover.y } : null;
  const texel = s && at ? texelAt(s, at.x, at.y) : null;
  const values = texel ? decodeChannel(st.channel, texel) : null;
  const onMove = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!s) return;
    const px = pixelOf(s, e.currentTarget.getBoundingClientRect(), e.clientX, e.clientY);
    setHover(px ? { snap: s, ...px } : null);
  };
  const channels = p.capture && p.pass ? passChannels(p.capture, p.pass) : [];
  return (
    <div className="flex min-h-0 min-w-0 flex-col">
      <div className="flex flex-wrap items-center gap-1 px-2 py-0.5">
        {channels.length > 1 &&
          channels.map((ch) => (
            <button
              type="button"
              key={ch}
              data-testid="frame-debugger-channel"
              data-channel={ch}
              aria-pressed={st.channel === ch}
              className={buttonClass(st.channel === ch)}
              onClick={() => setChannelFrameDebugger(p.store, ch)}
            >
              {CHANNEL_LABELS[ch]}
            </button>
          ))}
        {s && (
          <span
            className="text-vj-panel-fg-muted text-[11px]"
            data-testid="frame-debugger-snapshot"
          >
            {s.resource} {s.width}x{s.height}
            {s.width !== s.srcWidth ? ` of ${s.srcWidth}x${s.srcHeight}` : ' (full size)'}
          </span>
        )}
        {s && s.width !== s.srcWidth && (
          <button
            type="button"
            className={buttonClass()}
            data-testid="frame-debugger-full"
            disabled={st.fullStatus === 'loading'}
            onClick={() => void fullSizeFrameDebugger(p.store)}
            title="Read this target again at full resolution (one more capture of it)"
          >
            {st.fullStatus === 'loading' ? 'Reading…' : 'Full size'}
          </button>
        )}
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black">
        {s ? (
          <canvas
            ref={canvas}
            width={s.width}
            height={s.height}
            data-testid="frame-debugger-canvas"
            className="max-h-full max-w-full [image-rendering:pixelated]"
            onPointerMove={onMove}
            onPointerLeave={() => setHover(null)}
          />
        ) : (
          <span className="text-vj-panel-fg-muted text-xs">
            {p.pass && p.capture ? noSnapshotText(p.capture, p.pass) : 'Capture a frame.'}
          </span>
        )}
      </div>
      <Readout channel={st.channel} values={values} at={at} />
    </div>
  );
}

const SKIP_TEXT: Record<string, string> = {
  'no-work': 'the pass recorded no GPU work this frame',
  budget: 'over the capture memory bound',
  external: 'its target is external (the canvas)',
  buffer: 'it writes only buffers',
  format: 'its target format cannot be read',
  'not-sampled': 'its target cannot be sampled',
  error: 'the snapshot failed',
};

/** Why a pass has no snapshot. */
function noSnapshotText(c: GraphCapture, pass: CapturePass): string {
  const skip = c.skipped.find((s) => s.pass === pass.name);
  return skip
    ? `No snapshot of ${skip.resource}: ${SKIP_TEXT[skip.reason] ?? skip.reason}.`
    : 'No snapshot: the pass writes no texture.';
}

/** Switch the Code tab to a user function (existing functions API) and show it. */
function openFunction(id: string): void {
  selectFunctionSessions(getFunctionSessions(), id);
  execCommand(getWindowCommands(), 'panel.show', { id: PANEL_IDS.code });
}

function Details(p: { pass: CapturePass | null }) {
  const pass = p.pass;
  if (!pass) return <div className="text-vj-panel-fg-muted p-2 text-xs">No pass selected.</div>;
  const c = pass.counters;
  const row = (k: string, v: ReactNode) => (
    <div className="grid grid-cols-[6.5rem_1fr] gap-2 px-2 py-0.5" key={k}>
      <span className="text-vj-panel-fg-muted">{k}</span>
      <span className="min-w-0 break-words">{v}</span>
    </div>
  );
  const list = (rs: CapturePass['reads'], kind: string) =>
    rs.length ? (
      <ul data-testid={`frame-debugger-${kind}`}>
        {rs.map((r) => (
          <li key={r.name} data-resource={r.name}>
            <span className="font-mono">{r.name}</span>{' '}
            <span className="text-vj-panel-fg-muted">{resourceText(r)}</span>
          </li>
        ))}
      </ul>
    ) : (
      'none'
    );
  return (
    <div
      className="text-vj-panel-fg min-h-0 overflow-y-auto pb-2 text-xs"
      data-testid="frame-debugger-details"
      data-pass={pass.name}
    >
      <h3 className="px-2 py-1 font-semibold">{pass.name}</h3>
      {row('Queue', pass.queue)}
      {row('GPU time', `${ms(pass.gpuMs)} (avg)`)}
      {row('CPU encode', ms(pass.cpuMs))}
      {pass.error && row('Error', <span className="text-red-400">{pass.error}</span>)}
      {row(
        'Counts',
        <span data-testid="frame-debugger-counts">
          {c.renderPasses} render / {c.computePasses} compute passes; {c.draws} draws,{' '}
          {c.drawsIndexed} indexed, {c.drawsIndirect} indirect; {c.instances} instances;{' '}
          {c.dispatches} dispatches ({c.workgroups} groups), {c.dispatchesIndirect} indirect;{' '}
          {c.copies} copies
        </span>,
      )}
      {row('Reads', list(pass.reads, 'reads'))}
      {row('Writes', list(pass.writes, 'writes'))}
      {row(
        'Attachments',
        pass.attachments.length
          ? pass.attachments.map((a, i) => (
              <div key={i}>
                {a.colors
                  .map((col) => `${col.resource ?? '(view)'} ${col.loadOp}/${col.storeOp}`)
                  .join(', ') || 'no colour'}
                {a.depth
                  ? `; depth ${a.depth.resource ?? '(view)'} ${a.depth.readOnly ? 'read-only' : `${a.depth.loadOp}/${a.depth.storeOp}`}`
                  : ''}
              </div>
            ))
          : 'none',
      )}
      {row(
        'Pipelines',
        pass.pipelines.length ? (
          <ul data-testid="frame-debugger-pipelines">
            {pass.pipelines.map((pl, i) => (
              <li key={i}>
                <span className="font-mono">{pl.label || '(unlabelled)'}</span>{' '}
                <span className="text-vj-panel-fg-muted">
                  {pl.kind}
                  {pl.targets.length
                    ? `; blend ${pl.targets.map((t) => (t.blend ? `${t.blend.color} / ${t.blend.alpha}` : 'off')).join(', ')}`
                    : ''}
                  {pl.kind === 'render'
                    ? pl.depth
                      ? `; depth ${pl.depth.compare}${pl.depth.write ? ' write' : ' no write'}`
                      : pl.stages.length
                        ? '; no depth'
                        : '; state not recorded'
                    : ''}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          'none set (a copy-only or empty pass)'
        ),
      )}
      {row(
        'Shader',
        pass.source ? (
          <span>
            {(pass.source.wgsl ?? []).map((f) => (
              <span key={f} className="block font-mono" data-testid="frame-debugger-wgsl">
                {f}
              </span>
            ))}
            {(pass.source.functions ?? []).map((id) => (
              <button
                type="button"
                key={id}
                data-testid="frame-debugger-fn"
                data-fn={id}
                className="block font-mono text-sky-300 underline"
                onClick={() => openFunction(id)}
                title="Show this function in the Code tab"
              >
                {id}
              </button>
            ))}
          </span>
        ) : (
          'not described'
        ),
      )}
    </div>
  );
}

export function FrameDebuggerPanel({ large = false }: { large?: boolean }) {
  const store = pageStore();
  const st = useFrameDebugger(store);
  const c = st.capture;
  const pass = c && st.selected !== null ? (c.passes[st.selected] ?? null) : null;
  const snapshot = shownSnapshot(st);
  return (
    <div
      className="bg-vj-panel text-vj-panel-fg flex h-full min-h-0 flex-col text-xs"
      data-slot={large ? 'frame-debugger-view' : 'frame-debugger'}
    >
      <div className="border-vj-panel-border flex flex-wrap items-center gap-2 border-b px-2 py-0.5">
        <button
          type="button"
          className={buttonClass()}
          data-testid="frame-debugger-capture"
          disabled={st.status === 'capturing'}
          onClick={() => void captureFrameDebugger(store)}
          title="Record one frame of the game view (the output keeps running)"
        >
          {st.status === 'capturing' ? 'Capturing…' : 'Capture'}
        </button>
        {!large && (
          <button
            type="button"
            className={buttonClass()}
            data-testid="frame-debugger-open-large"
            onClick={() =>
              execCommand(getWindowCommands(), 'panel.show', { id: PANEL_IDS.frameDebuggerView })
            }
            title="Show the preview as a centre tab"
          >
            Open large
          </button>
        )}
        <label
          className="flex items-center gap-1"
          title="Display only: the readout shows raw values"
        >
          <span className="text-vj-panel-fg-muted">Exposure</span>
          <input
            type="range"
            min={-8}
            max={8}
            step={0.5}
            value={st.display.exposure}
            className={`${RANGE_CLASS} w-24 flex-none`}
            data-testid="frame-debugger-exposure"
            onChange={(e) => setDisplayFrameDebugger(store, { exposure: Number(e.target.value) })}
          />
          <span className="w-10 font-mono">{st.display.exposure.toFixed(1)}</span>
        </label>
        <select
          className={FIELD_CLASS}
          value={st.display.tonemap}
          data-testid="frame-debugger-tonemap"
          title="Display only"
          onChange={(e) =>
            setDisplayFrameDebugger(store, {
              tonemap: e.target.value === 'reinhard' ? 'reinhard' : 'clamp',
            })
          }
        >
          <option value="clamp">clamp</option>
          <option value="reinhard">Reinhard</option>
        </select>
        <span
          className={`text-[11px] ${st.status === 'error' ? 'text-red-400' : 'text-vj-panel-fg-muted'}`}
          data-testid="frame-debugger-status"
          data-status={st.status}
          data-span={c?.stats.frameSpanMs ?? ''}
          data-baseline={c?.stats.baselineSpanMs ?? ''}
          data-execute={c?.stats.executeMs ?? ''}
          data-readback={c?.stats.readbackMs ?? ''}
          data-bytes={c?.bytes ?? ''}
          data-round-trip={st.roundTripMs ?? ''}
        >
          {st.status === 'error'
            ? st.error
            : c
              ? `${c.view} frame ${c.frameIndex}: ${c.passes.length} passes, ${c.snapshots.length} snapshots (${bytesText(c)})${
                  c.skipped.length ? `, ${c.skipped.length} not snapshot` : ''
                }; GPU span ${ms(c.stats.frameSpanMs)} (avg ${ms(c.stats.baselineSpanMs)})`
              : 'No capture yet.'}
        </span>
      </div>
      {c ? (
        <div
          className={`grid min-h-0 flex-1 ${
            large ? 'grid-cols-[14rem_1fr_20rem]' : 'grid-cols-[12rem_1fr_16rem]'
          }`}
        >
          <PassList
            capture={c}
            selected={st.selected}
            onPick={(i) => selectPassFrameDebugger(store, i)}
          />
          <Preview store={store} snapshot={snapshot} pass={pass} capture={c} />
          <Details pass={pass} />
        </div>
      ) : (
        <div className="text-vj-panel-fg-muted flex flex-1 items-center justify-center p-3">
          Capture records one frame of the game view: every pass, its resources and a snapshot after
          it.
        </div>
      )}
    </div>
  );
}

export function FrameDebuggerView() {
  return <FrameDebuggerPanel large />;
}
