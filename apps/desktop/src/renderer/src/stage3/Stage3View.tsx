// React shell for the stage-3 camera view: mounts a 16:9 canvas (largest that fits the visual
// slot) over the stage-1 visual while open, and hands it to the imperative Stage3View. All GPU work
// and camera math stay outside React.
import { useCallback, useEffect, useRef, useState } from 'react';
import { getDebugSource } from '../capture/view/source';
import { parseCaptureTarget } from '../capture/target';
import { getEngine } from '../engine';
import { OUTPUT_ASPECT_16_9 } from './camera/projection';
import { isStage3Toggle } from './view/input';
import { Stage3View as Controller, type Stage3ViewState } from './view/stage3-view';
import { orientationUvTransform } from '../../../shared/orientation';
import { getMidi, onMidiSlots } from '../midi';
import { installVfxDevHook, VFX_POINTCLOUD_ON } from './vfx/dev';
import { VfxHud } from './vfx/VfxHud';
import { VfxLayer } from './vfx/vfx-layer';

/** Dev: VITE_CAMERA_VIEW=1 opens the view at startup (and connects to VITE_CAPTURE_TARGET if set). */
const AUTOSHOW = import.meta.env['VITE_CAMERA_VIEW'] === '1';
/** Dev: VITE_CAMERA_VIEW_AUTOSWITCH_MS=N toggles phone <-> free every N ms (screenshots of both views). */
const AUTOSWITCH_MS = Number(import.meta.env['VITE_CAMERA_VIEW_AUTOSWITCH_MS'] ?? 0);

export function useStage3Toggle(): [boolean, () => void] {
  const [open, setOpen] = useState(AUTOSHOW);
  const toggle = useCallback(() => setOpen((v) => !v), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isStage3Toggle(e)) return;
      e.preventDefault();
      toggle();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggle]);
  return [open, toggle];
}

export function Stage3Layer({ open }: { open: boolean }) {
  return open ? <Stage3Canvas /> : null;
}

function Stage3Canvas() {
  const boxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const ctl = useRef<Controller | null>(null);
  const [state, setState] = useState<Stage3ViewState | null>(null);
  const [vfx, setVfx] = useState<VfxLayer | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const compile = window.api?.compiler;
    const layer = new VfxLayer({
      compile: compile ? (req) => compile.compile(req) : null,
      midiSlots: () => getMidi().slots,
      initialThrottle: VFX_POINTCLOUD_ON ? [1] : [],
    });
    const unMidi = onMidiSlots((slots) => layer.onMidi(slots));
    const unHook = installVfxDevHook(layer);
    setVfx(layer);
    const c = new Controller({
      canvas,
      source: getDebugSource(),
      getDevice: () => getEngine().getDevice(),
      uvTransformFor: orientationUvTransform,
      passes: [layer],
      // The depth test pattern only while every VFX lane is off.
      showTestPattern: () => !layer.anyAwake(),
    });
    ctl.current = c;
    c.start();
    const poll = setInterval(() => setState(c.getState()), 250);
    const sw = AUTOSWITCH_MS > 0 ? setInterval(() => c.rig.toggle(), AUTOSWITCH_MS) : null;
    return () => {
      clearInterval(poll);
      if (sw) clearInterval(sw);
      c.stop();
      unMidi();
      unHook();
      ctl.current = null;
    };
  }, []);

  // Largest 16:9 rectangle inside the slot.
  useEffect(() => {
    const box = boxRef.current;
    const canvas = canvasRef.current;
    if (!box || !canvas) return;
    const fit = () => {
      const w = box.clientWidth;
      const h = box.clientHeight;
      const cw = Math.min(w, h * OUTPUT_ASPECT_16_9);
      canvas.style.width = `${Math.floor(cw)}px`;
      canvas.style.height = `${Math.floor(cw / OUTPUT_ASPECT_16_9)}px`;
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(box);
    return () => ro.disconnect();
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
      className="absolute inset-0 flex items-center justify-center bg-black"
      data-slot="stage3"
    >
      <canvas ref={canvasRef} className="block" />
      {vfx ? <VfxHud stats={vfxStats(vfx)} /> : null}
      <div className="pointer-events-none absolute top-2 left-2 font-mono text-xs text-neutral-300">
        stage 3 · {state?.mode ?? '-'} view · 1st-person{' '}
        {(state?.firstPersonWeight ?? 0).toFixed(2)} · frame {state?.lastFrameId ?? '-'}
        {state?.error ? ` · ${state.error}` : ''}
        <div className="opacity-60">
          V / Cmd+Shift+V: phone / free · drag orbit · right-drag pan · wheel zoom · F re-frame ·
          Cmd+Shift+3 close
        </div>
      </div>
    </div>
  );
}

const statsFns = new WeakMap<VfxLayer, () => ReturnType<VfxLayer['stats']>>();
function vfxStats(v: VfxLayer) {
  let f = statsFns.get(v);
  if (!f) {
    f = () => v.stats();
    statsFns.set(v, f);
  }
  return f;
}
