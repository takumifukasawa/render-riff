// The stage-3 readouts (T316 / T403, U10): the status line, the orientation mode control, the
// foldable key hint, the field line and the VFX lane HUD, fed by the engine's `hud.tick`.
// Two places, one component (same test ids):
//  - `panel`: the Stage 3 panel (Production's bottom group). Nothing of this is drawn over the
//    code tab (decision 0015 addendum Q88).
//  - `overlay`: over the image in Show (code over image): collapsed to one status line with a
//    toggle (remembered, readouts-state.ts), 32 px targets, a dark backing under the text.
import { useState } from 'react';
import { getFunctionSessions } from '../editor/functions/app-functions';
import { diagnosticsFunctionSessions } from '../editor/functions/sessions';
import { useEngineEvent } from '../host/engine-client';
import type { Stage3Hud } from '../host/protocol';
import { ORIENTATION_MODES } from './camera/pose-orientation';
import { FieldHud } from './field/FieldHud';
import { readoutsExpandedSetter, useReadoutsExpanded } from './readouts-state';
import { AUTOSHOW, sendStage3 as send } from './stage3-shell';
import { shortcutHint } from './view/shortcut-table';
import type { Stage3ViewState } from './view/stage3-view';
import { VfxHud } from './vfx/VfxHud';

export type ReadoutsVariant = 'panel' | 'overlay';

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

const BTN = 'ring-vj-control-border rounded ring-1 ring-inset';

function StatusBlock({
  variant,
  hud,
  expanded,
  onToggleExpanded,
}: {
  variant: ReadoutsVariant;
  hud: Stage3Hud | null;
  expanded: boolean;
  onToggleExpanded: () => void;
}) {
  const state = hud?.state ?? null;
  // The shortcut hint is long; collapsed by default.
  const [hintOpen, setHintOpen] = useState(false);
  const overlay = variant === 'overlay';
  // Show targets >= 32 px (decision 0013); the panel keeps the compact Production size.
  const size = overlay ? 'min-h-8 min-w-8 px-2' : 'px-1';
  const cls = overlay
    ? 'absolute bottom-2 left-2 z-20 max-w-[48%] rounded bg-black/85 px-2 py-1 font-mono text-[11px] text-neutral-100'
    : 'mb-2 rounded bg-black/40 px-2 py-1';
  return (
    <div data-layer="operator" data-testid="stage3-status" className={cls}>
      {overlay ? (
        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="stage3-readouts-toggle"
            aria-expanded={expanded}
            title={expanded ? 'Collapse the stage-3 readouts' : 'Expand the stage-3 readouts'}
            onClick={onToggleExpanded}
            className={`${BTN} ${size} shrink-0 bg-neutral-700 text-neutral-100`}
          >
            {expanded ? '- stage 3' : '+ stage 3'}
          </button>
          {expanded ? null : (
            <div data-testid="stage3-status-line" className="min-w-0 truncate">
              {statusLine(state)}
            </div>
          )}
        </div>
      ) : null}
      {expanded || !overlay ? (
        <>
          {hintOpen ? (
            <div data-testid="stage3-hint" className="mb-1 opacity-70">
              {shortcutHint()}
            </div>
          ) : null}
          {overlay ? null : <div data-testid="stage3-status-line">{statusLine(state)}</div>}
          {overlay && expanded ? (
            <div data-testid="stage3-status-line" className="mt-0.5">
              {statusLine(state)}
            </div>
          ) : null}
          <div className="mt-0.5 flex flex-wrap items-center gap-1" data-testid="orientation-mode">
            <span className="text-neutral-400">orientation</span>
            {ORIENTATION_MODES.map((m) => (
              <button
                key={m}
                type="button"
                data-testid={`orientation-mode-${m}`}
                aria-pressed={state?.orientationMode === m}
                title={ORIENTATION_MODE_HINT[m]}
                onClick={() => send({ type: 'stage3.orientationMode', mode: m })}
                className={`rounded ${size} ${state?.orientationMode === m ? 'bg-emerald-600 text-white' : 'bg-neutral-700 text-neutral-300'}`}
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
              className={`${BTN} ml-auto bg-neutral-700 ${size} text-neutral-300`}
            >
              {hintOpen ? '- keys' : '+ keys'}
            </button>
          </div>
          {hud?.field ? <FieldHud field={hud.field} /> : null}
        </>
      ) : null}
    </div>
  );
}

export function Stage3Readouts({ variant }: { variant: ReadoutsVariant }) {
  const tick = useEngineEvent('hud.tick');
  const open = useEngineEvent('stage3.open')?.open ?? AUTOSHOW;
  const expandedSetting = useReadoutsExpanded();
  const hud: Stage3Hud | null = open ? (tick?.stage3 ?? null) : null;
  const overlay = variant === 'overlay';
  const expanded = !overlay || expandedSetting;
  const vfx = hud ? (
    <VfxHud
      hud={hud}
      send={send}
      variant={variant}
      diagnostics={(id) => diagnosticsFunctionSessions(getFunctionSessions(), id)}
    />
  ) : null;
  if (overlay)
    return (
      <>
        {expanded ? vfx : null}
        <StatusBlock
          variant={variant}
          hud={hud}
          expanded={expanded}
          onToggleExpanded={() => readoutsExpandedSetter(!expandedSetting)}
        />
      </>
    );
  return (
    <div
      data-testid="stage3-panel"
      className="bg-vj-panel h-full overflow-auto p-2 font-mono text-[11px] text-neutral-200"
    >
      {open ? null : (
        <div data-testid="stage3-closed" className="mb-2 text-neutral-400">
          The stage-3 view is closed: View &gt; Stage 3 camera view opens it.
        </div>
      )}
      <StatusBlock variant={variant} hud={hud} expanded onToggleExpanded={() => undefined} />
      {vfx}
    </div>
  );
}
