import { useEffect, useState } from 'react';
import {
  PREVIEW_MODES,
  RcamCapture,
  initialStatus,
  type CaptureStatus,
  type PreviewOptions,
} from './rcam-capture';
import { RemoteScreen } from './remote/RemoteScreen';

function connectionText(s: CaptureStatus): string {
  if (s.connection === 'connected')
    return `connected ${s.peer ?? ''}${s.link ? ` (${s.link})` : ''}`;
  return s.connection;
}

function listenText(s: CaptureStatus): string {
  const links = s.listeners.length > 0 ? s.listeners.join(' + ') : 'none';
  return s.wifiEnabled
    ? `${links}: ${s.address ?? '(no Wi-Fi)'}:${s.port} + Bonjour`
    : `${links} only (127.0.0.1:${s.port}, no Wi-Fi, no Bonjour)`;
}

export function App() {
  const [status, setStatus] = useState<CaptureStatus>(initialStatus);
  const [error, setError] = useState<string | null>(null);
  const [uiHidden, setUiHidden] = useState(false);
  const [remoteOpen, setRemoteOpen] = useState(false);

  useEffect(() => {
    let remove: (() => void) | undefined;
    let cancelled = false;
    RcamCapture.getStatus()
      .then((s) => !cancelled && setStatus(s))
      .catch((e: unknown) => setError(String(e)));
    RcamCapture.addListener('status', setStatus)
      .then((h) => {
        if (cancelled) void h.remove();
        else remove = () => void h.remove();
      })
      .catch((e: unknown) => setError(String(e)));
    return () => {
      cancelled = true;
      remove?.();
    };
  }, []);

  const run = (action: 'start' | 'stop') =>
    RcamCapture[action]()
      .then((s) => {
        setStatus(s);
        setError(null);
      })
      .catch((e: unknown) => setError(String(e)));

  const setPreview = (o: PreviewOptions) =>
    RcamCapture.setPreview(o)
      .then((s) => {
        setStatus(s);
        setError(null);
      })
      .catch((e: unknown) => setError(String(e)));

  const setWifi = (enabled: boolean) =>
    RcamCapture.setWifiEnabled({ enabled })
      .then((s) => {
        setStatus(s);
        setError(null);
      })
      .catch((e: unknown) => setError(String(e)));

  const pv = status.preview;
  const sliders: [string, string, number, number, number, 'near' | 'far' | 'maskAlpha', boolean][] =
    [
      ['Near (m)', 'near', 0, 5, 0.05, 'near', pv.mode === 'depth'],
      ['Far (m)', 'far', 0.1, 10, 0.1, 'far', pv.mode === 'depth'],
      ['Mask alpha', 'alpha', 0, 1, 0.05, 'maskAlpha', pv.mode === 'mask'],
    ];

  const rows: [string, string, string][] = [
    ['Connection', 'connection', connectionText(status)],
    ['Listening', 'listen', listenText(status)],
    ['FPS sent / ARKit', 'fps', `${status.fps.toFixed(1)} / ${status.sourceFps.toFixed(1)}`],
    ['Target', 'target', `${status.targetFps} fps, ${status.rgb}`],
    ['Frames sent', 'sent', String(status.framesSent)],
    ['Dropped', 'dropped', String(status.framesDropped)],
    ['Queue', 'queue', String(status.queueDepth)],
    ['Rejected conn.', 'rejected', String(status.rejectedConnections)],
    ...(status.interrupted
      ? [
          ['ARKit session', 'interrupted', 'interrupted (camera unavailable)'] as [
            string,
            string,
            string,
          ],
        ]
      : []),
    [
      'ARKit tracking',
      'tracking',
      status.tracking + (status.trackingReason ? ` (${status.trackingReason})` : ''),
    ],
    ['Depth', 'depth', status.depthAvailable ? 'yes' : 'no'],
    ['Person mask', 'mask', status.personMask],
    ['Thermal', 'thermal', status.thermal],
    ['Session', 'session', status.sessionId.slice(0, 8)],
  ];

  // Panels are semi-transparent so the native preview behind the (transparent) web view stays visible.
  const panel = 'rounded bg-neutral-900/60 backdrop-blur-sm';

  if (remoteOpen) {
    return (
      <RemoteScreen
        connected={status.connection === 'connected'}
        onClose={() => setRemoteOpen(false)}
      />
    );
  }

  if (uiHidden) {
    return (
      <button
        aria-label="Show panels"
        data-testid="show-ui"
        className="fixed inset-0 h-full w-full bg-transparent"
        onClick={() => setUiHidden(false)}
      />
    );
  }

  return (
    // Landscape-only app (iPhone 16 Pro landscape = 874 x 402 CSS px): two columns, each scrolls on
    // its own if it ever overflows; the safe-area insets keep controls clear of the Dynamic Island
    // (left / right) and the home indicator (bottom). Narrow viewports stack the columns.
    <main
      data-testid="layout"
      className="flex h-full flex-col gap-3 overflow-y-auto pt-[max(env(safe-area-inset-top),0.5rem)] pr-[max(env(safe-area-inset-right),0.75rem)] pb-[max(env(safe-area-inset-bottom),0.5rem)] pl-[max(env(safe-area-inset-left),0.75rem)] sm:grid sm:grid-cols-2 sm:overflow-hidden"
    >
      <div className="flex min-h-0 flex-col gap-2 sm:overflow-y-auto">
        <div className="flex items-center justify-between">
          <h1 className="rounded bg-neutral-900/60 px-2 text-lg font-semibold">
            RenderRiff Capture
          </h1>
          <button
            className="min-h-[44px] rounded bg-neutral-900/60 px-3 py-1 text-sm"
            data-testid="open-remote"
            onClick={() => setRemoteOpen(true)}
          >
            Remote
          </button>
          <button
            className="rounded bg-neutral-900/60 px-3 py-1 text-sm"
            data-testid="hide-ui"
            onClick={() => setUiHidden(true)}
          >
            Hide UI
          </button>
        </div>

        <div className="flex gap-2">
          <button
            className="flex-1 rounded bg-emerald-600 p-2.5 font-medium disabled:opacity-40"
            disabled={status.capturing}
            onClick={() => void run('start')}
          >
            Start
          </button>
          <button
            className="flex-1 rounded bg-red-600 p-2.5 font-medium disabled:opacity-40"
            disabled={!status.capturing}
            onClick={() => void run('stop')}
          >
            Stop
          </button>
        </div>

        <section className={`${panel} flex flex-col gap-2 p-3 text-sm`} aria-label="preview">
          <div role="group" aria-label="Preview mode" className="grid grid-cols-5 gap-1">
            {PREVIEW_MODES.map((m) => (
              <button
                key={m}
                data-testid={`mode-${m}`}
                aria-pressed={pv.mode === m}
                className={`rounded p-2 text-xs ${pv.mode === m ? 'bg-sky-600' : 'bg-neutral-800/70'}`}
                onClick={() => void setPreview({ mode: m })}
              >
                {m}
              </button>
            ))}
          </div>
          {sliders.map(([label, id, min, max, step, key, active]) =>
            active ? (
              <label key={id} className="flex items-center gap-2">
                <span className="w-24">{label}</span>
                <input
                  data-testid={`slider-${id}`}
                  className="flex-1"
                  type="range"
                  min={min}
                  max={max}
                  step={step}
                  value={pv[key]}
                  onChange={(e) => void setPreview({ [key]: Number(e.target.value) })}
                />
                <span className="w-10 text-right tabular-nums">{pv[key].toFixed(2)}</span>
              </label>
            ) : null,
          )}
          {!status.capturing && pv.mode !== 'off' && (
            <p className="text-xs text-neutral-300">Press Start to see the live preview.</p>
          )}
        </section>

        <section
          className={`${panel} flex flex-col gap-1 p-3 text-sm ${status.wifiEnabled ? 'border border-amber-400' : ''}`}
          aria-label="link"
        >
          <label className="flex items-center gap-2">
            <input
              data-testid="wifi-switch"
              type="checkbox"
              role="switch"
              checked={status.wifiEnabled}
              onChange={(e) => void setWifi(e.target.checked)}
            />
            <span className="font-medium">Wi-Fi (insecure)</span>
          </label>
          <p className="text-xs text-neutral-300">
            Default is USB only. Wi-Fi has no authentication or encryption: anyone on the same
            network can view the camera and depth stream or take over the connection. Use it only on
            a trusted network.
          </p>
          {status.wifiEnabled && (
            <p
              data-testid="wifi-warning"
              className="rounded bg-amber-500 px-2 py-1 text-xs font-semibold text-black"
            >
              WI-FI IS ON (INSECURE): listening on the network and advertising over Bonjour
            </p>
          )}
        </section>
      </div>

      <div className="flex min-h-0 flex-col gap-2 sm:overflow-y-auto">
        <dl
          className={`${panel} grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 p-3 text-xs`}
          aria-label="status"
        >
          {rows.map(([label, id, value]) => (
            <div key={id} className="contents">
              <dt className="text-neutral-300">{label}</dt>
              <dd data-testid={id} className="min-w-0 break-all">
                {value}
              </dd>
            </div>
          ))}
        </dl>
        <p className="rounded bg-neutral-900/60 p-1 text-xs text-neutral-300">
          The Mac connects to this phone over USB (default) or, when enabled, Wi-Fi, and can
          start/stop capture remotely.
        </p>
        {(error ?? status.error) && <p className="text-sm text-red-400">{error ?? status.error}</p>}
      </div>
    </main>
  );
}
