import { useEffect, useRef, useState } from 'react';
import type { CaptureCandidate, CaptureStatus } from '../../../../shared/capture';
import { getAppDevice, getAppHost } from '../../host/app-host';
import { parseCaptureTarget } from '../target';
import { legendStops, DEFAULT_FAR_M, DEFAULT_NEAR_M } from './colormap';
import {
  CaptureDebugView as Controller,
  type Panels,
  type ViewStats,
  createCaptureDebugView,
  showCaptureDebugView,
  disposeCaptureDebugView,
  setRangeCaptureDebugView,
  setMaskAlphaCaptureDebugView,
} from './debug-view';
import { AUTOSHOW } from './shortcut';
import { getDebugSource } from './source';
import { listOptions, WIFI_HINT } from './list-options';

const fmt = (n: number | null | undefined, d = 1): string =>
  n === null || n === undefined || !Number.isFinite(n) ? '-' : n.toFixed(d);

function Panel({
  title,
  children,
  note,
}: {
  title: string;
  children: React.ReactNode;
  note?: string;
}) {
  return (
    <figure className="m-0 flex min-w-0 flex-col gap-0.5">
      <figcaption className="text-[10px] opacity-70">
        {title}
        {note ? ` ${note}` : ''}
      </figcaption>
      {children}
    </figure>
  );
}

const canvasCls = 'w-full bg-black [image-rendering:pixelated]';

function Legend({ near, far }: { near: number; far: number }) {
  const stops = legendStops(near, far, 8);
  const css = stops.map((s) => `rgb(${s.rgb.map((c) => Math.round(c * 255)).join(',')})`).join(',');
  return (
    <div data-slot="depth-legend">
      <div className="h-2 w-full" style={{ background: `linear-gradient(90deg,${css})` }} />
      <div className="flex justify-between text-[10px] opacity-70">
        <span>{fmt(near, 2)} m</span>
        <span>
          <span className="inline-block h-2 w-2 align-middle" style={{ background: '#4a0a4a' }} />{' '}
          no depth
        </span>
        <span>{fmt(far, 2)} m</span>
      </div>
    </div>
  );
}

function ConnectionBar({ status }: { status: CaptureStatus | null }) {
  const api = window.api?.capture;
  const [list, setList] = useState<CaptureCandidate[]>([]);
  const [sel, setSel] = useState('auto');
  const [manual, setManual] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [includeWifi, setIncludeWifi] = useState(false);
  const refresh = () =>
    void api?.list(listOptions(includeWifi)).then(setList, (e: unknown) => setErr(String(e)));
  useEffect(refresh, [includeWifi]); // eslint-disable-line react-hooks/exhaustive-deps

  const connect = () => {
    if (!api) return;
    try {
      let target;
      if (manual.trim() !== '') target = parseCaptureTarget(manual);
      else if (sel === 'auto') target = { kind: 'auto' as const };
      else if (sel === 'wifi') target = { kind: 'wifi' as const };
      else target = list.find((c) => c.id === sel)?.target ?? { kind: 'auto' as const };
      setErr(null);
      void api.connect(target).catch((e: unknown) => setErr(String(e)));
    } catch (e) {
      setErr(String(e));
    }
  };
  const connected = status !== null && status.state !== 'idle';
  return (
    <div className="flex flex-wrap items-center gap-2" data-slot="capture-connection">
      <select
        className="border-vj-control-border rounded border bg-neutral-800 px-1 py-0.5"
        value={sel}
        onChange={(e) => setSel(e.target.value)}
      >
        <option value="auto">USB (default)</option>
        <option value="wifi">Wi-Fi (insecure, phone must enable it)</option>
        {list.map((c) => (
          <option key={c.id} value={c.id}>
            {c.link === 'wifi' ? 'Wi-Fi (insecure)' : 'USB'}: {c.label}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="border-vj-control-border rounded border bg-neutral-800 px-2 py-0.5"
        onClick={refresh}
      >
        Refresh
      </button>
      <label className="flex items-center gap-1" title={WIFI_HINT}>
        <input
          type="checkbox"
          checked={includeWifi}
          onChange={(e) => setIncludeWifi(e.target.checked)}
        />
        Include Wi-Fi (insecure)
      </label>
      <span className="text-[10px] opacity-70">{WIFI_HINT}</span>
      <input
        className="border-vj-control-border w-36 rounded border bg-neutral-800 px-1 py-0.5"
        placeholder="host[:port] / usb:id"
        value={manual}
        onChange={(e) => setManual(e.target.value)}
      />
      {connected ? (
        <button
          type="button"
          className="border-vj-control-border rounded border bg-neutral-700 px-2 py-0.5"
          onClick={() => void api?.disconnect()}
        >
          Disconnect
        </button>
      ) : (
        <button
          type="button"
          className="border-vj-control-border rounded border bg-neutral-700 px-2 py-0.5"
          onClick={connect}
        >
          Connect
        </button>
      )}
      <span className="font-mono opacity-80" data-slot="capture-status">
        {status
          ? `${status.state} · link ${status.link ?? '-'} · ${status.endpoint ?? '-'}${
              status.lastError ? ` · ${status.lastError}` : ''
            }`
          : 'no status'}
        {err ? ` · ${err}` : ''}
      </span>
    </div>
  );
}

/** Operator-layer debug panel (not part of the audience overlay). Mounted only while open. */
export function CaptureDebugPanel({ open }: { open: boolean }) {
  if (!open) return null;
  return <PanelBody />;
}

function PanelBody() {
  const rgb = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const depth = useRef<HTMLCanvasElement>(null);
  const confidence = useRef<HTMLCanvasElement>(null);
  const mask = useRef<HTMLCanvasElement>(null);
  const pose = useRef<HTMLCanvasElement>(null);
  const ctl = useRef<Controller | null>(null);
  const [stats, setStats] = useState<ViewStats | null>(null);
  const [status, setStatus] = useState<CaptureStatus | null>(null);
  const [range, setRange] = useState<[number, number]>([DEFAULT_NEAR_M, DEFAULT_FAR_M]);
  const [maskAlpha, setMaskAlpha] = useState(0.5);

  useEffect(() => {
    const source = getDebugSource();
    const p = {
      rgb: rgb.current,
      overlay: overlay.current,
      depth: depth.current,
      confidence: confidence.current,
      mask: mask.current,
      pose: pose.current,
    };
    if (!source || Object.values(p).some((c) => !c)) return;
    const panels = p as Panels;
    const c = createCaptureDebugView({
      source,
      panels,
      // Output-side surface: the host's device, ingest scheduled in the host's one loop.
      getDevice: () => getAppDevice(),
      requestFrame: (cb) => getAppHost().requestFrame(() => cb()),
      cancelFrame: (h) => getAppHost().cancelFrame(h),
      onStats: setStats,
    });
    ctl.current = c;
    showCaptureDebugView(c);
    return () => {
      disposeCaptureDebugView(c);
      ctl.current = null;
    };
  }, []);

  useEffect(() => window.api?.capture.onStatus(setStatus), []);
  // Dev: auto-connect to VITE_CAPTURE_TARGET when the view was auto-opened.
  useEffect(() => {
    if (!AUTOSHOW || import.meta.env['VITE_CAPTURE_SCRIPT']) return; // the dev log script connects
    void window.api?.capture
      .connect(parseCaptureTarget(import.meta.env['VITE_CAPTURE_TARGET'] as string | undefined))
      .catch((e: unknown) => console.warn('[capture-view] autoconnect failed', e));
  }, []);
  useEffect(
    () => (ctl.current ? setRangeCaptureDebugView(ctl.current, range[0], range[1]) : undefined),
    [range],
  );
  useEffect(
    () => (ctl.current ? setMaskAlphaCaptureDebugView(ctl.current, maskAlpha) : undefined),
    [maskAlpha],
  );

  const dev = status?.device;
  return (
    <section
      className="border-vj-panel-border bg-vj-panel text-vj-panel-fg fixed top-2 right-2 z-50 flex w-[760px] max-w-[96vw] flex-col gap-2 rounded border p-2 text-xs shadow-xl"
      data-slot="capture-debug"
      aria-label="Capture debug view"
    >
      <ConnectionBar status={status} />
      {status?.playback?.active ? (
        <div className="font-mono text-amber-300" data-slot="capture-playback">
          live paused during playback · {status.playback.file ?? '-'} · {status.playback.index + 1}/
          {status.playback.count} · loops {status.playback.loops}
        </div>
      ) : null}
      <div className="grid grid-cols-3 gap-2">
        <Panel title="RGB" note={stats?.rgbSize ? `${stats.rgbSize[0]}x${stats.rgbSize[1]}` : ''}>
          <canvas ref={rgb} className={canvasCls} />
        </Panel>
        <Panel
          title="Depth"
          note={stats?.depthSize ? `${stats.depthSize[0]}x${stats.depthSize[1]}` : ''}
        >
          <canvas ref={depth} width={256} height={192} className={canvasCls} />
          <Legend near={range[0]} far={range[1]} />
        </Panel>
        <Panel title="Confidence (red 0 / amber 1 / green 2)">
          <canvas ref={confidence} className={canvasCls} />
        </Panel>
        <Panel title="RGB + person mask">
          <canvas ref={overlay} className={canvasCls} />
        </Panel>
        <Panel title="Person mask">
          <canvas ref={mask} className={canvasCls} />
        </Panel>
        <Panel title="Pose (camera axes)">
          <canvas ref={pose} width={160} height={120} className={canvasCls} />
        </Panel>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-1">
          near
          <input
            type="range"
            min={0}
            max={5}
            step={0.05}
            value={range[0]}
            onChange={(e) => setRange([Number(e.target.value), range[1]])}
          />
        </label>
        <label className="flex items-center gap-1">
          far
          <input
            type="range"
            min={0.5}
            max={10}
            step={0.1}
            value={range[1]}
            onChange={(e) => setRange([range[0], Number(e.target.value)])}
          />
        </label>
        <label className="flex items-center gap-1">
          mask alpha
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={maskAlpha}
            onChange={(e) => setMaskAlpha(Number(e.target.value))}
          />
        </label>
      </div>
      <pre
        className="m-0 font-mono text-[11px] leading-snug whitespace-pre-wrap"
        data-slot="capture-text"
      >
        {stats
          ? [
              `source ${stats.source}  frame ${stats.frameId}  session ${stats.sessionId ?? '-'}  tracking ${stats.trackingState}${stats.trackingReason ? ` (${stats.trackingReason})` : ''}`,
              `intrinsics fx ${fmt(stats.intrinsics.fx)} fy ${fmt(stats.intrinsics.fy)} cx ${fmt(stats.intrinsics.cx)} cy ${fmt(stats.intrinsics.cy)}  ref ${stats.intrinsics.refW}x${stats.intrinsics.refH}`,
              `cameraToWorld t = (${stats.translation.map((v) => fmt(v, 3)).join(', ')}) m`,
              `fps ${fmt(stats.fpsReceived)}  decode ${fmt(stats.decodeMs)} ms  latency ${fmt(status?.stats.latencyMs ?? stats.latencyMs)} ms (clock offset ${fmt(status?.stats.clockOffsetMs)} ms)`,
              `dropped: view-skipped ${stats.skippedLocal}  queue ${status?.stats.framesDropped ?? '-'}  dup ${status?.stats.duplicatesDropped ?? '-'}  device ${dev?.framesDropped ?? '-'}`,
            ].join('\n')
          : 'waiting for frames…'}
      </pre>
    </section>
  );
}
