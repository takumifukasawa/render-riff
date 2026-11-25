import { useEffect, useState } from 'react';
import { RcamCapture, initialStatus, type CaptureStatus } from './rcam-capture';

function connectionText(s: CaptureStatus): string {
  if (s.connection === 'connected')
    return `connected ${s.peer ?? ''}${s.link ? ` (${s.link})` : ''}`;
  return s.connection;
}

export function App() {
  const [status, setStatus] = useState<CaptureStatus>(initialStatus);
  const [error, setError] = useState<string | null>(null);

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

  const rows: [string, string, string][] = [
    ['Connection', 'connection', connectionText(status)],
    ['Listening on', 'listen', `${status.address ?? '(no Wi-Fi)'}:${status.port}`],
    ['FPS sent / ARKit', 'fps', `${status.fps.toFixed(1)} / ${status.sourceFps.toFixed(1)}`],
    ['Target', 'target', `${status.targetFps} fps, ${status.rgb}`],
    ['Frames sent', 'sent', String(status.framesSent)],
    ['Dropped', 'dropped', String(status.framesDropped)],
    ['Queue', 'queue', String(status.queueDepth)],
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

  return (
    <main className="mx-auto flex h-full max-w-md flex-col gap-4 p-4 pt-[env(safe-area-inset-top)]">
      <h1 className="text-lg font-semibold">RenderRiff Capture</h1>

      <div className="flex gap-2">
        <button
          className="flex-1 rounded bg-emerald-600 p-3 font-medium disabled:opacity-40"
          disabled={status.capturing}
          onClick={() => void run('start')}
        >
          Start
        </button>
        <button
          className="flex-1 rounded bg-red-600 p-3 font-medium disabled:opacity-40"
          disabled={!status.capturing}
          onClick={() => void run('stop')}
        >
          Stop
        </button>
      </div>

      <dl className="grid grid-cols-2 gap-2 rounded bg-neutral-900 p-3 text-sm" aria-label="status">
        {rows.map(([label, id, value]) => (
          <div key={id} className="contents">
            <dt>{label}</dt>
            <dd data-testid={id} className="break-all">
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-xs text-neutral-400">
        The Mac connects to this phone (USB or Wi-Fi, Bonjour _renderriff._tcp) and can start/stop
        capture remotely.
      </p>
      {(error ?? status.error) && <p className="text-sm text-red-400">{error ?? status.error}</p>}
    </main>
  );
}
