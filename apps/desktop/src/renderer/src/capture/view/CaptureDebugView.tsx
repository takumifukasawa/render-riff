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
import { Button, Checkbox, Select, Slider, TextField, Tooltip } from '../../kit';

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
      <figcaption className="text-vj-xs opacity-70">
        {title}
        {note ? ` ${note}` : ''}
      </figcaption>
      {children}
    </figure>
  );
}

const canvasCls = 'bg-vj-viewport w-full [image-rendering:pixelated]';

function Legend({ near, far }: { near: number; far: number }) {
  const stops = legendStops(near, far, 8);
  // token-exempt: the depth colormap is data (the same ramp the canvas draws)
  const css = stops.map((s) => `rgb(${s.rgb.map((c) => Math.round(c * 255)).join(',')})`).join(',');
  return (
    <div data-slot="depth-legend">
      <div className="rr-legend-bar" style={{ background: `linear-gradient(90deg,${css})` }} />
      <div className="text-vj-xs flex justify-between opacity-70">
        <span>{fmt(near, 2)} m</span>
        <span>
          {/* token-exempt: the colormap's "no depth" colour (data) */}
          <span className="rr-legend-swatch" style={{ background: '#4a0a4a' }} /> no depth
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
      <Select
        aria-label="Capture link"
        testId="capture-link-select"
        value={sel}
        onChange={setSel}
        options={[
          { value: 'auto', label: 'USB (default)' },
          { value: 'wifi', label: 'Wi-Fi (insecure, phone must enable it)' },
          ...list.map((c) => ({
            value: c.id,
            label: `${c.link === 'wifi' ? 'Wi-Fi (insecure)' : 'USB'}: ${c.label}`,
          })),
        ]}
      />
      <Button onClick={refresh}>Refresh</Button>
      <Tooltip text={WIFI_HINT}>
        <Checkbox checked={includeWifi} onChange={setIncludeWifi}>
          Include Wi-Fi (insecure)
        </Checkbox>
      </Tooltip>
      <span className="text-vj-xs opacity-70">{WIFI_HINT}</span>
      <TextField
        className="w-36"
        aria-label="Capture target"
        placeholder="host[:port] / usb:id"
        value={manual}
        onChange={(e) => setManual(e.target.value)}
      />
      {connected ? (
        <Button onClick={() => void api?.disconnect()}>Disconnect</Button>
      ) : (
        <Button onClick={connect}>Connect</Button>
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
    <section className="rr-float-panel" data-slot="capture-debug" aria-label="Capture debug view">
      <ConnectionBar status={status} />
      {status?.playback?.active ? (
        <div className="font-mono text-vj-state-warn-fg" data-slot="capture-playback">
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
        <Slider
          label="near"
          min={0}
          max={5}
          step={0.05}
          value={range[0]}
          onChange={(v) => setRange([v, range[1]])}
        />
        <Slider
          label="far"
          min={0.5}
          max={10}
          step={0.1}
          value={range[1]}
          onChange={(v) => setRange([range[0], v])}
        />
        <Slider
          label="mask alpha"
          min={0}
          max={1}
          step={0.05}
          value={maskAlpha}
          onChange={setMaskAlpha}
        />
      </div>
      <pre
        className="text-vj-xs m-0 font-mono leading-snug whitespace-pre-wrap"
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
