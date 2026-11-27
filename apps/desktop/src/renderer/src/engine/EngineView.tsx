// Places the stage-1 canvas (an output surface: the engine service starts the Engine on it, see
// host/surfaces.ts) and shows status + FPS from engine events. No GPU work and no Engine access
// here: status comes from `engine.status`, FPS / particle count from the 4 Hz `hud.tick`.
import { useEffect, useRef } from 'react';
import { useEngineEvent } from '../host/engine-client';
import { getOutputSurfaces } from '../host/surfaces';
import { FREE_LAYOUT } from '@render-riff/vfx';
import { describeStatus } from './status';

export function EngineView() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const status = useEngineEvent('engine.status')?.status ?? { state: 'idle' as const };
  const hud = useEngineEvent('hud.tick')?.engine;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    // StrictMode's mount -> cleanup -> mount only detaches / re-attaches the same canvas
    // (Engine.init is idempotent for it; detach stops the Engine's frames).
    return getOutputSurfaces().attach('stage1', canvas);
  }, []);

  const bad = status.state === 'error' || status.state === 'device-lost';
  return (
    <div className="absolute inset-0">
      <canvas ref={canvasRef} className="block h-full w-full" />
      <div
        className={`pointer-events-none absolute bottom-2 left-2 font-mono text-xs ${bad ? 'text-red-400' : 'text-neutral-400'}`}
      >
        {describeStatus(status)} · {(hud?.fps ?? 0).toFixed(0)} fps ·{' '}
        {(hud?.particleCount ?? FREE_LAYOUT.defaultParticleCount).toLocaleString()} particles
      </div>
    </div>
  );
}
