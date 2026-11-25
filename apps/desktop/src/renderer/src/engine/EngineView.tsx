// Mounts the canvas and hands it to the Engine. All GPU work stays in Engine;
// this component only attaches, starts/stops, and displays status + FPS.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { getEngine, type Engine, type EngineStatus } from './index';

function describe(s: EngineStatus): string {
  switch (s.state) {
    case 'error':
      return `error: ${s.message}`;
    case 'device-lost':
      return `device lost (${s.reason}): ${s.message}`;
    default:
      return s.state;
  }
}

export function EngineView({ engine = getEngine() }: { engine?: Engine }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const subscribe = useCallback((onChange: () => void) => engine.subscribe(onChange), [engine]);
  const status = useSyncExternalStore(subscribe, () => engine.getStatus());
  const [fps, setFps] = useState(0);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    // init() is idempotent (same promise for the same canvas): StrictMode's
    // mount -> cleanup -> mount only toggles start/stop.
    engine.init(canvas).catch(() => {}); // failure is surfaced via status
    engine.start();
    return () => engine.stop();
  }, [engine]);

  useEffect(() => {
    const id = setInterval(() => setFps(engine.getStats().fps), 500);
    return () => clearInterval(id);
  }, [engine]);

  const bad = status.state === 'error' || status.state === 'device-lost';
  return (
    <div className="absolute inset-0">
      <canvas ref={canvasRef} className="block h-full w-full" />
      <div
        className={`pointer-events-none absolute bottom-2 left-2 font-mono text-xs ${bad ? 'text-red-400' : 'text-neutral-400'}`}
      >
        {describe(status)} · {fps.toFixed(0)} fps · {engine.particleCount.toLocaleString()}{' '}
        particles
      </div>
    </div>
  );
}
