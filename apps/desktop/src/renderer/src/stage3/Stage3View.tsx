// Editor-window shell of the stage-3 camera view (T411): while the view is open, a 16:9 input pad
// (largest that fits the visual slot; the frames themselves are drawn in the OUTPUT window,
// Stage3Output.tsx) that turns mouse / keys into protocol messages, plus the HUD / status panel
// from `hud.tick` events. The view itself (Stage3View on the render host, lanes, field, params,
// MIDI bindings) is engine-side (stage3/stage3-runtime.ts, driven by host/engine-service.ts).
import { useEffect, useRef, useState } from 'react';
import { parseCaptureTarget } from '../capture/target';
import { getFunctionSessions } from '../editor/functions/app-functions';
import { useEngineEvent } from '../host/engine-client';
import type { Stage3Hud } from '../host/protocol';
import { ORIENTATION_MODES } from './camera/pose-orientation';
import { FieldHud } from './field/FieldHud';
import { AUTOSHOW, sendStage3 as send, fit16x9, useStage3Input } from './stage3-shell';
import { shortcutHint } from './view/shortcut-table';
import type { Stage3ViewState } from './view/stage3-view';
import { VfxHud } from './vfx/VfxHud';
import { diagnosticsFunctionSessions } from '../editor/functions/sessions';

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
    `stage 3 · camera ${state ? (state.liveName ?? 'Main Camera (own view)') : '-'}` +
    ` · real image ${(state?.firstPersonWeight ?? 0).toFixed(2)}` +
    ` · frame ${state?.lastFrameId ?? '-'}` +
    (o ? ` · ${o}` : '') +
    (state?.cubePlaced ? ' · cube' : '') +
    (state && state.debug !== 'off' ? ` · debug ${state.debug}` : '') +
    (state?.droppedFrames ? ` · dropped ${state.droppedFrames}` : '') +
    (state?.error ? ` · ${state.error}` : '')
  );
}

export { useStage3Toggle } from './stage3-shell';

export function Stage3Layer({ open }: { open: boolean }) {
  return open ? <Stage3Canvas /> : null;
}

function Stage3Canvas() {
  const boxRef = useRef<HTMLDivElement>(null);
  const padRef = useRef<HTMLDivElement>(null);
  const hud: Stage3Hud | null = useEngineEvent('hud.tick')?.stage3 ?? null;
  const state = hud?.state ?? null;
  // The shortcut hint is long; collapsed by default so it hides little code in the overlay layout.
  const [hintOpen, setHintOpen] = useState(false);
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
      className="absolute inset-0 flex items-center justify-center bg-black"
      data-slot="stage3"
    >
      {/* input pad: drag / wheel steer the free camera drawn in the output window */}
      <div
        ref={padRef}
        data-slot="stage3-pad"
        className="block border border-neutral-500"
        title="Stage-3 view input (the frames are in the output window)"
      />
      {hud ? (
        <VfxHud
          hud={hud}
          send={send}
          diagnostics={(id) => diagnosticsFunctionSessions(getFunctionSessions(), id)}
        />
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
          <span className="text-neutral-400">(O)</span>
          <button
            type="button"
            data-testid="stage3-hint-toggle"
            aria-expanded={hintOpen}
            title="Show / hide the shortcut hint"
            onClick={() => setHintOpen((v) => !v)}
            className="ring-vj-control-border ml-auto rounded bg-neutral-700 ring-1 ring-inset px-1 text-neutral-300"
          >
            {hintOpen ? '- keys' : '+ keys'}
          </button>
        </div>
        {hud?.field ? <FieldHud field={hud.field} /> : null}
      </div>
    </div>
  );
}
