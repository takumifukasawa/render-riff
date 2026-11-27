// React shell for the stage-3 camera view: mounts a 16:9 canvas (largest that fits the visual
// slot) over the stage-1 visual while open. Since T403 the view itself (Stage3View on the render
// host, lanes, field, params, MIDI bindings) is engine-side (stage3/stage3-runtime.ts, driven by
// host/engine-service.ts); this shell only places the canvas surface, turns DOM input into
// protocol messages and renders the HUD / status panel from `hud.tick` events.
import { useCallback, useEffect, useRef, useState } from 'react';
import { parseCaptureTarget } from '../capture/target';
import { getFunctionSessions } from '../editor/functions/app-functions';
import { getEngineClient, useEngineEvent } from '../host/engine-client';
import type { EngineCommand, Stage3Hud } from '../host/protocol';
import { getOutputSurfaces } from '../host/surfaces';
import type { CameraMode } from './camera/camera-rig';
import { OUTPUT_ASPECT_16_9 } from './camera/projection';
import { ORIENTATION_MODES } from './camera/pose-orientation';
import { fieldActionKey } from './field/field';
import { FieldHud } from './field/FieldHud';
import { attachStage3Input, isEditableTarget, isStage3Toggle } from './view/input';
import { shortcutHint } from './view/shortcut-table';
import type { Stage3ViewState } from './view/stage3-view';
import { VfxHud } from './vfx/VfxHud';

/** Dev: VITE_CAMERA_VIEW=1 opens the view at startup (and connects to VITE_CAPTURE_TARGET if set). */
const AUTOSHOW = import.meta.env['VITE_CAMERA_VIEW'] === '1';

const send = (cmd: EngineCommand) => getEngineClient().send(cmd);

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

/** Open state = the engine side's (`stage3.open`); the key and the View menu send `stage3.toggle`. */
export function useStage3Toggle(): [boolean, () => void] {
  const open = useEngineEvent('stage3.open')?.open ?? AUTOSHOW;
  const toggle = useCallback(() => send({ type: 'stage3.toggle' }), []);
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
  const hud: Stage3Hud | null = useEngineEvent('hud.tick')?.stage3 ?? null;
  const state = hud?.state ?? null;
  // The UI's knowledge of the camera mode (preventDefault / whether a drag is sent); the engine
  // re-checks. Follows the ticks; a view switch flips it at once.
  const mode = useRef<CameraMode>('phone');
  useEffect(() => {
    if (state) mode.current = state.mode;
  }, [state]);
  // The shortcut hint is long; collapsed by default so it hides little code in the overlay layout.
  const [hintOpen, setHintOpen] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    // The canvas is an output surface: the engine service builds the stage-3 runtime on it.
    const detach = getOutputSurfaces().attach('stage3', canvas);
    const detachInput = attachStage3Input(
      canvas,
      (input) => {
        if (input.kind === 'viewSwitch') mode.current = mode.current === 'free' ? 'phone' : 'free';
        send({ type: 'stage3.input', input });
      },
      () => mode.current,
    );
    const onFieldKey = (e: KeyboardEvent) => {
      const a = fieldActionKey(e, isEditableTarget(e.target));
      if (!a) return;
      e.preventDefault();
      send({ type: 'field.action', action: a });
    };
    window.addEventListener('keydown', onFieldKey);
    return () => {
      window.removeEventListener('keydown', onFieldKey);
      detachInput();
      detach();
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
      {hud ? (
        <VfxHud hud={hud} send={send} diagnostics={(id) => getFunctionSessions().diagnostics(id)} />
      ) : null}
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
              onClick={() => send({ type: 'stage3.orientationMode', mode: m })}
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
        {hud?.field ? <FieldHud field={hud.field} /> : null}
      </div>
    </div>
  );
}
