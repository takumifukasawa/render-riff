// Output-window shell of the stage-3 camera view (T411): while the view is open, a 16:9 canvas
// (largest that fits the window) over the stage-1 canvas. The canvas is an output surface: the
// engine service builds the stage-3 runtime on it. Mouse / keys on this window work too (a human
// may click it), but the output never needs focus: the editor forwards the same input.
import { useEffect, useRef } from 'react';
import { useEngineEvent } from '../host/engine-client';
import { getOutputSurfaces, attachOutputSurfaces } from '../host/surfaces';
import { fit16x9, useStage3Input } from './stage3-shell';

export function Stage3Output({ open }: { open: boolean }) {
  return open ? <Stage3OutputCanvas /> : null;
}

function Stage3OutputCanvas() {
  const boxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const state = useEngineEvent('hud.tick')?.stage3?.state ?? null;
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    return attachOutputSurfaces(getOutputSurfaces(), 'stage3', canvas);
  }, []);
  useStage3Input(canvasRef, state);
  useEffect(() => {
    const box = boxRef.current;
    const el = canvasRef.current;
    return box && el ? fit16x9(box, el) : undefined;
  }, []);
  return (
    <div
      ref={boxRef}
      className="bg-vj-viewport absolute inset-0 flex items-center justify-center"
      data-slot="stage3-output"
    >
      <canvas ref={canvasRef} className="block" />
    </div>
  );
}
