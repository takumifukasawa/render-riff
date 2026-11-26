// React shell for the stage-3 camera view: mounts a 16:9 canvas (largest that fits the visual
// slot) over the stage-1 visual while open, and hands it to the imperative Stage3View. All GPU work
// and camera math stay outside React.
import { useCallback, useEffect, useRef, useState } from 'react';
import { getDebugSource } from '../capture/view/source';
import { parseCaptureTarget } from '../capture/target';
import { getEngine } from '../engine';
import { BACKGROUND_DEBUG_MODES } from './background/params';
import { OUTPUT_ASPECT_16_9 } from './camera/projection';
import { ORIENTATION_MODES } from './camera/pose-orientation';
import { isEditableTarget, isStage3Toggle } from './view/input';
import { shortcutHint } from './view/shortcut-table';
import { Stage3View as Controller, type Stage3ViewState } from './view/stage3-view';
import { orientationUvTransform } from '../../../shared/orientation';
import { ParamRegistry } from '@render-riff/params';
import { SharedResourceRegistry } from '@render-riff/gpu-pass';
import { FreeParticlesPass } from '@render-riff/vfx';
import { installStage3TestHook, STAGE3_TEST_HOOK } from './test-hook';
import { createAppField, fieldActionKey, type AppField } from './field/field';
import { FieldHud } from './field/FieldHud';
import { bindMidiToParams, getMidi } from '../midi';
import { installVfxDevHook, VFX_FREE_ON, VFX_INITIAL_THROTTLE } from './vfx/dev';
import { VfxHud, type VfxHudSources } from './vfx/VfxHud';
import { ViewThrottleFollower } from './vfx/view-throttle';
import { bindCameraParams } from './camera/camera-params';
import { smoothstep } from './camera/camera-rig';
import { createAppVfxLayer } from './vfx/vfx-layer';
import { setActiveVfxLayer } from './vfx/active-layer';
import { setActiveFieldPass } from './field/active-field';
import {
  FIELD_FUNCTION_ID,
  laneFunctionId,
  loadFieldSource,
  loadLaneSources,
  getFunctionSessions,
} from '../editor/functions/app-functions';

/** Dev: VITE_CAMERA_VIEW=1 opens the view at startup (and connects to VITE_CAPTURE_TARGET if set). */
const AUTOSHOW = import.meta.env['VITE_CAMERA_VIEW'] === '1';
/** Dev: VITE_CAMERA_VIEW_AUTOSWITCH_MS=N toggles phone <-> free every N ms (screenshots of both views). */
const AUTOSWITCH_MS = Number(import.meta.env['VITE_CAMERA_VIEW_AUTOSWITCH_MS'] ?? 0);
/** Dev: VITE_CAMERA_VIEW_CUBE=<distance>[,<size>] auto-places the M2 cube on the first capture frame. */
const DEV_CUBE = parseDevCube(import.meta.env['VITE_CAMERA_VIEW_CUBE'] as string | undefined);
/** Dev: VITE_CAMERA_VIEW_DEBUG=depth|occlusion|points starts in that background debug view. */
const DEV_DEBUG = BACKGROUND_DEBUG_MODES.find(
  (m) => m === import.meta.env['VITE_CAMERA_VIEW_DEBUG'],
);

function parseDevCube(v: string | undefined): { distance: number; size?: number } | null {
  if (!v) return null;
  const [d, sz] = v.split(',').map(Number);
  if (!(d! > 0)) return null;
  return sz! > 0 ? { distance: d!, size: sz! } : { distance: d! };
}

const ORIENTATION_MODE_LABEL = { landscape: 'landscape', lock: 'lock', auto4: '4-way' } as const;
const ORIENTATION_MODE_HINT = {
  landscape: 'Follow the pose between the two landscape sides only (portrait poses are ignored)',
  lock: 'Freeze the current orientation',
  auto4: 'Follow the pose in all four orientations',
} as const;

/** `landscapeRight (pose, landscape-auto)` / `landscapeLeft (locked)` / `portrait (pose, 4-way)`. */
export function orientationText(s: Stage3ViewState): string {
  if (!s.orientation) return '';
  if (s.orientationMode === 'lock') return `${s.orientation} (locked)`;
  const mode = s.orientationMode === 'landscape' ? 'landscape-auto' : '4-way';
  return `${s.orientation} (${s.orientationSource ?? '-'}, ${mode})`;
}

function statusLine(state: Stage3ViewState | null): string {
  const o = state ? orientationText(state) : '';
  return (
    `stage 3 · ${state?.mode ?? '-'} view · 1st-person ${(state?.firstPersonWeight ?? 0).toFixed(2)}` +
    ` · frame ${state?.lastFrameId ?? '-'}` +
    (o ? ` · ${o}` : '') +
    (state?.cubePlaced ? ' · cube' : '') +
    (state && state.debug !== 'off' ? ` · debug ${state.debug}` : '') +
    (state?.droppedFrames ? ` · dropped ${state.droppedFrames}` : '') +
    (state?.error ? ` · ${state.error}` : '')
  );
}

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
    // Same action from View > Stage 3 camera view (main -> renderer).
    const unMenu = window.api?.menu?.onStage3Toggle(toggle);
    return () => {
      window.removeEventListener('keydown', onKey);
      unMenu?.();
    };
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
  const [hud, setHud] = useState<VfxHudSources | null>(null);
  const [field, setField] = useState<AppField | null>(null);
  // The shortcut hint is long; collapsed by default so it hides little code in the overlay layout.
  const [hintOpen, setHintOpen] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const compile = window.api?.compiler;
    // Shared GPU buffers between passes (T308 contract): the field provides, lanes / debug read.
    const shared = new SharedResourceRegistry();
    const layer = createAppVfxLayer({
      compile: compile ? (req) => compile.compile(req) : null,
      midiSlots: () => getMidi().slots,
      initialThrottle: VFX_INITIAL_THROTTLE,
      shared,
      // Lane `update` diagnostics belong to that lane's editable function (editor switcher).
      onDiagnostics: (laneId, list) =>
        getFunctionSessions().setDiagnostics(laneFunctionId(laneId), list),
    });
    // The editor applies lane edits through this layer; saved lane sources go live on open.
    setActiveVfxLayer(layer);
    void loadLaneSources(window.api?.sketch);
    const unHook = installVfxDevHook(layer);
    const c = new Controller({
      canvas,
      source: getDebugSource(),
      getDevice: () => getEngine().getDevice(),
      uvTransformFor: orientationUvTransform,
      cube: DEV_CUBE ? { ...DEV_CUBE, autoPlace: true } : undefined,
      background: DEV_DEBUG ? { debug: DEV_DEBUG } : undefined,
    });
    // 3D grid field (T308): transparent slot BEFORE the lanes (they read / splat this frame's
    // field); its debug views in the overlay slot.
    const fieldCtl = createAppField({
      shared,
      compile: compile ? (req) => compile.compile(req) : null,
      pose: () => c.rig.capturePose(),
      midiSlots: () => getMidi().slots,
      onDiagnostics: (list) => getFunctionSessions().setDiagnostics(FIELD_FUNCTION_ID, list),
    });
    setField(fieldCtl);
    setActiveFieldPass(fieldCtl.pass);
    void loadFieldSource(window.api?.sketch);
    c.passes.add(fieldCtl.pass);
    c.passes.add(fieldCtl.debug);
    // VFX lanes: transparent slot, after the cube (opaque) and background filled the depth.
    c.passes.add(layer);
    const onFieldKey = (e: KeyboardEvent) => {
      const a = fieldActionKey(e, isEditableTarget(e.target));
      if (!a) return;
      e.preventDefault();
      fieldCtl.act(a);
    };
    window.addEventListener('keydown', onFieldKey);
    // Free particles (stage 1's 1M particles as a lane): draws the Engine-hosted simulation in
    // the same slot; Throttle 0 (off) unless VITE_VFX_FREE_ON=1.
    const free = new FreeParticlesPass({
      source: () => getEngine().getFreeParticles(),
      initialThrottle: VFX_FREE_ON ? 1 : 0,
      pose: () => c.rig.capturePose(),
      // No phone pose yet: anchor in front of the free camera (not the origin).
      fallbackPose: () => c.rig.free.cameraToWorld(),
      // Asleep (Throttle <= 0.01 for 1 s): the Engine stops stepping the simulation; the Engine
      // is resumed on close (cleanup), so stage 1 is unaffected while this view is closed.
      setSimulationPaused: (p) => getEngine().setFreeParticlesPaused(p),
    });
    c.passes.add(free);
    // Params of this view (namespaces `background`, `vfx.<lane>`), driven by the MIDI targets.
    const params = new ParamRegistry();
    params.register(c.background);
    for (const s of layer.paramSets()) params.register(s);
    params.register(fieldCtl.pass.params);
    params.register(free.params);
    // Output fit (crop / letterbox, crop offset): MIDI-bindable, applied to the rig live.
    const cam = bindCameraParams(c.rig, c);
    // The O key (and the panel buttons) change the view's mode: keep the param (MIDI) in step.
    c.onOrientationMode = (m) => cam.params.set('orientationMode', m);
    params.register(cam.params);
    // View transition: the PointCloud lane's Throttle follows firstPersonWeight (manual wins).
    const follower = layer.laneIds().includes('pointcloud')
      ? new ViewThrottleFollower(layer.params('pointcloud'))
      : null;
    if (follower) {
      c.passes.add({
        name: 'view-throttle-link',
        slot: 'opaque',
        prepare: () => follower.update(c.rig.mode, smoothstep(c.rig.linearWeight)),
        encode: () => {},
      });
    }
    setHud({
      stats: () => layer.stats(),
      free: () => free.stats(),
      reanchorFree: () => free.reanchor(),
      registry: params,
      diagnostics: (id) => getFunctionSessions().diagnostics(id),
    });
    const unMidi = bindMidiToParams(params);
    const unStage3Hook = STAGE3_TEST_HOOK ? installStage3TestHook(c, canvas, free) : () => {};
    ctl.current = c;
    c.start();
    const poll = setInterval(() => setState(c.getState()), 250);
    const sw = AUTOSWITCH_MS > 0 ? setInterval(() => c.rig.toggle(), AUTOSWITCH_MS) : null;
    return () => {
      clearInterval(poll);
      if (sw) clearInterval(sw);
      c.stop();
      window.removeEventListener('keydown', onFieldKey);
      fieldCtl.dispose();
      layer.dispose();
      setActiveVfxLayer(null);
      setActiveFieldPass(null);
      unMidi();
      follower?.dispose();
      cam.dispose();
      getEngine().setFreeParticlesPaused(false);
      unHook();
      unStage3Hook();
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
      {hud ? <VfxHud src={hud} /> : null}
      {/* ONE bottom-left panel (T316): view state, orientation (+ mode control), field line, foldable
          key hint. z-20: above the editor slot (z-10) in the overlay layout; a dark panel keeps it
          readable over code. Nothing sits at the top-left, so the editor's first lines stay visible. */}
      <div
        data-layer="operator"
        data-testid="stage3-status"
        className="absolute bottom-2 left-2 z-20 max-w-[48%] rounded bg-black/75 px-2 py-1 font-mono text-[11px] text-neutral-200"
      >
        {hintOpen ? (
          <div data-testid="stage3-hint" className="mb-1 opacity-70">
            {shortcutHint()}
          </div>
        ) : null}
        <div data-testid="stage3-status-line">{statusLine(state)}</div>
        <div className="mt-0.5 flex items-center gap-1" data-testid="orientation-mode">
          <span className="text-neutral-400">orientation</span>
          {ORIENTATION_MODES.map((m) => (
            <button
              key={m}
              type="button"
              data-testid={`orientation-mode-${m}`}
              aria-pressed={state?.orientationMode === m}
              title={ORIENTATION_MODE_HINT[m]}
              onClick={() => {
                if (ctl.current) ctl.current.orientationMode = m;
              }}
              className={`rounded px-1 ${state?.orientationMode === m ? 'bg-emerald-600 text-white' : 'bg-neutral-700 text-neutral-300'}`}
            >
              {ORIENTATION_MODE_LABEL[m]}
            </button>
          ))}
          <span className="text-neutral-500">(O)</span>
          <button
            type="button"
            data-testid="stage3-hint-toggle"
            aria-expanded={hintOpen}
            title="Show / hide the shortcut hint"
            onClick={() => setHintOpen((v) => !v)}
            className="ml-auto rounded bg-neutral-700 px-1 text-neutral-300"
          >
            {hintOpen ? '- keys' : '+ keys'}
          </button>
        </div>
        {field ? <FieldHud field={field} /> : null}
      </div>
    </div>
  );
}
