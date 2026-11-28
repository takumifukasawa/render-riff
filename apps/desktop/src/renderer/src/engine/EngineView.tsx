// The stage-1 visual, split by window (T411):
// - `EngineCanvas` (output window) places the stage-1 canvas, an output surface: the engine
//   service starts the Engine on it (see host/surfaces.ts). No text is drawn over the output.
// - `EngineStatusLine` (editor window) shows status + FPS from engine events: status from
//   `engine.status`, FPS / particle count from the 4 Hz `hud.tick`.
// No GPU work and no Engine access in either.
import { useEffect, useRef } from 'react';
import { useEngineEvent } from '../host/engine-client';
import { getOutputSurfaces, attachOutputSurfaces } from '../host/surfaces';
import { FREE_LAYOUT } from '@render-riff/vfx';
import { describeStatus } from './status';

export function EngineCanvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    // StrictMode's mount -> cleanup -> mount only detaches / re-attaches the same canvas
    // (Engine.init is idempotent for it; detach stops the Engine's frames).
    return attachOutputSurfaces(getOutputSurfaces(), 'stage1', canvas);
  }, []);
  return (
    <div className="absolute inset-0">
      <canvas ref={canvasRef} className="block h-full w-full" />
    </div>
  );
}

export function EngineStatusLine() {
  const status = useEngineEvent('engine.status')?.status ?? { state: 'idle' as const };
  const hud = useEngineEvent('hud.tick')?.engine;
  const bad = status.state === 'error' || status.state === 'device-lost';
  return (
    <div
      data-slot="engine-status"
      // U04 (decision 0013): text over the image gets a backing
      className={`pointer-events-none absolute bottom-2 left-2 rounded bg-black/75 px-1.5 py-0.5 font-mono text-xs ${bad ? 'text-red-300' : 'text-neutral-300'}`}
    >
      {describeStatus(status)} · {(hud?.fps ?? 0).toFixed(0)} fps ·{' '}
      {(hud?.particleCount ?? FREE_LAYOUT.defaultParticleCount).toLocaleString()} particles
    </div>
  );
}
