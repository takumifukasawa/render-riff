import { useEffect, useState } from 'react';
import {
  RcamCapture,
  initialStatus,
  type CaptureStatus,
  type SpikeReportEvent,
} from './rcam-capture';

const TARGETS = ['(auto: USB first)', 'Wi-Fi (Bonjour)', 'Manual address'] as const;

export function App() {
  const [status, setStatus] = useState<CaptureStatus>(initialStatus);
  const [target, setTarget] = useState<string>(TARGETS[0]);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<SpikeReportEvent | null>(null);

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
    let removeReport: (() => void) | undefined;
    RcamCapture.addListener('report', setReport)
      .then((h) => {
        if (cancelled) void h.remove();
        else removeReport = () => void h.remove();
      })
      .catch((e: unknown) => setError(String(e)));
    RcamCapture.getReport()
      .then((r) => {
        if (cancelled) return;
        setReport({ json: r.json, progress: r.progress });
        // Launch arg `--spike-auto` (devicectl) makes the app run the spike sequence on startup.
        if (r.autoRequested && r.progress === 'idle') void RcamCapture.spikeAuto({ seconds: 10 });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      remove?.();
      removeReport?.();
    };
  }, []);

  const run = (action: 'start' | 'stop') =>
    RcamCapture[action]()
      .then((s) => {
        setStatus(s);
        setError(null);
      })
      .catch((e: unknown) => setError(String(e)));

  return (
    <main className="mx-auto flex h-full max-w-md flex-col gap-4 p-4 pt-[env(safe-area-inset-top)]">
      <h1 className="text-lg font-semibold">RenderRiff Capture</h1>

      <label className="flex flex-col gap-1 text-sm">
        Target
        <select
          className="rounded bg-neutral-800 p-2"
          value={target}
          onChange={(e) => setTarget(e.target.value)}
        >
          {TARGETS.map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
      </label>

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
        <dt>Connection</dt>
        <dd data-testid="connection">{status.connection}</dd>
        <dt>FPS</dt>
        <dd data-testid="fps">{status.fps.toFixed(1)}</dd>
        <dt>ARKit tracking</dt>
        <dd data-testid="tracking">{status.tracking}</dd>
        <dt>Depth available</dt>
        <dd data-testid="depth">{status.depthAvailable ? 'yes' : 'no'}</dd>
        <dt>Heartbeat</dt>
        <dd data-testid="heartbeat">{status.heartbeat}</dd>
      </dl>
      <section
        className="flex flex-col gap-2 rounded bg-neutral-900 p-3 text-xs"
        aria-label="spike"
      >
        <div className="flex gap-2 text-sm">
          <button
            className="flex-1 rounded bg-sky-700 p-2"
            onClick={() => void RcamCapture.spikeAuto({ seconds: 10 })}
          >
            Run spike (10s + 10s)
          </button>
          <button
            className="flex-1 rounded bg-neutral-700 p-2"
            onClick={() => void navigator.clipboard?.writeText(report?.json ?? '')}
          >
            Copy report
          </button>
        </div>
        <p data-testid="spike-progress">spike: {report?.progress ?? 'idle'}</p>
        <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all">
          {report ? JSON.stringify(JSON.parse(report.json), null, 1) : '(no report)'}
        </pre>
      </section>
      {error && <p className="text-sm text-red-400">{error}</p>}
    </main>
  );
}
