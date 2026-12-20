// Editor-window shell of the stage-3 camera view (T411): while the view is open, a 16:9 input pad
// (largest that fits the visual slot; the frames themselves are drawn in the OUTPUT window,
// Stage3Output.tsx) that turns mouse / keys into protocol messages. The status / HUD readouts
// (`hud.tick`) are Stage3Readouts.tsx: over the image in Show, the Stage 3 panel in Production (U10). The view itself (Stage3View on the render host, lanes, field, params,
// MIDI bindings) is engine-side (stage3/stage3-runtime.ts, driven by host/engine-service.ts).
import { useEffect, useRef } from 'react';
import { parseCaptureTarget } from '../capture/target';
import { useEngineEvent } from '../host/engine-client';
import { Tooltip } from '../kit';
import { Stage3Readouts } from './Stage3Readouts';
import { AUTOSHOW, fit16x9, useStage3Input } from './stage3-shell';

export { useStage3Toggle } from './stage3-shell';

export function Stage3Layer({ open, readouts }: { open: boolean; readouts: boolean }) {
  return open ? <Stage3Canvas readouts={readouts} /> : null;
}

function Stage3Canvas({ readouts }: { readouts: boolean }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const padRef = useRef<HTMLDivElement>(null);
  const state = useEngineEvent('hud.tick')?.stage3?.state ?? null;
  useStage3Input(padRef, state);
  useEffect(() => {
    const box = boxRef.current;
    const el = padRef.current;
    return box && el ? fit16x9(box, el) : undefined;
  }, []);

  useEffect(() => {
    if (!AUTOSHOW || !import.meta.env['VITE_CAPTURE_TARGET']) return;
    void window.api?.capture
      .connect(parseCaptureTarget(import.meta.env['VITE_CAPTURE_TARGET'] as string))
      .catch((e: unknown) => console.warn('[stage3] autoconnect failed', e));
  }, []);

  return (
    <div
      ref={boxRef}
      className="bg-vj-viewport absolute inset-0 flex items-center justify-center"
      data-slot="stage3"
    >
      {/* input pad: drag / wheel steer the free camera drawn in the output window */}
      <Tooltip text="Stage-3 view input (the frames are in the output window)">
        <div
          ref={padRef}
          data-slot="stage3-pad"
          className="border-vj-control-border block border"
        />
      </Tooltip>
      {/* U10: the readouts are over the image only in Show (code over image); in Production they
          are the Stage 3 panel (never over the code tab) */}
      {readouts ? <Stage3Readouts variant="overlay" /> : null}
    </div>
  );
}
