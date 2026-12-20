// The stage-1 visual, split by window (T411):
// - `EngineCanvas` (output window) places the stage-1 canvas, an output surface: the engine
//   service starts the Engine on it (see host/surfaces.ts). No text is drawn over the output.
// - `EngineStatusLine` (editor window) shows status + FPS from engine events: status from
//   `engine.status`, FPS / particle count from the 4 Hz `hud.tick`.
// No GPU work and no Engine access in either.
import { useEffect, useRef } from 'react';
import { useEngineEvent } from '../host/engine-client';
import { getOutputSurfaces, attachOutputSurfaces } from '../host/surfaces';
import { FREE_PARTICLES_DEFAULT_COUNT } from '@render-riff/features';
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

/**
 * `show` (V02, decision 0013 "no developer readouts" in Show): the line is hidden while the engine
 * runs, and says only the engine state when it is in error (no fps / particle count).
 */
export function EngineStatusLine({ show = false }: { show?: boolean } = {}) {
  const status = useEngineEvent('engine.status')?.status ?? { state: 'idle' as const };
  const hud = useEngineEvent('hud.tick')?.engine;
  const bad = status.state === 'error' || status.state === 'device-lost';
  if (show && !bad) return null;
  return (
    <div
      data-slot="engine-status"
      // U04 (decision 0013): text over the image gets a backing
      className={`pointer-events-none absolute bottom-2 left-2 rounded bg-vj-viewport/75 px-1.5 py-0.5 font-mono text-xs ${bad ? 'text-vj-state-danger-fg' : 'text-vj-panel-fg'}`}
    >
      {describeStatus(status)}
      {!show && (
        <>
          {' '}
          · {(hud?.fps ?? 0).toFixed(0)} fps ·{' '}
          {(hud?.particleCount ?? FREE_PARTICLES_DEFAULT_COUNT).toLocaleString()} particles
        </>
      )}
    </div>
  );
}
