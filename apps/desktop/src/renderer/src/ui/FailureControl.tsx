// Failure-mode HUD (T410, decision 0011 #15): the panic action (bypass / blackout, same as the
// keys and the MIDI param `panic.mode`; inspector Output section since U03) and a short status
// line for what the output side is doing about a failure: GPU device recovery, a post pass that
// was disabled (fallback blit) (developer panel since U03).
import { PANIC_BLACKOUT_LABEL, PANIC_BYPASS_LABEL } from '../../../shared/panic-keys';
import { useCommand } from '../commands/window-commands';
import { getEngineClient, useEngineEvent } from '../host/engine-client';
import type { EngineHud } from '../host/protocol';
import type { HostStats } from '../host/render-host';
import { Toggle } from '../inspector/controls';

const togglePanic = (mode: 'bypass' | 'blackout') =>
  getEngineClient().send({ type: 'panic.toggle', mode });
const toggleBypass = () => togglePanic('bypass');
const toggleBlackout = () => togglePanic('blackout');

/**
 * The panic commands `panic.bypass` / `panic.blackout` (Cmd/Ctrl+Shift+P / K in
 * commands/keymap.ts: they work wherever the focus is, editor included).
 */
export function usePanicKeys(): void {
  useCommand('panic.bypass', 'Panic: bypass (plain scene)', toggleBypass);
  useCommand('panic.blackout', 'Panic: blackout', toggleBlackout);
}

/** The status text, or null when nothing is wrong (pure: unit tested). */
export function failureStatus(
  h: HostStats | undefined,
  lastGood?: EngineHud['lastGood'],
): string | null {
  // R401 crash-loop breaker: the saved sources were not restored at this start
  const skipped =
    lastGood?.state === 'skipped'
      ? `last-good not restored (the previous start crashed restoring it): ${lastGood.skipped.length} source(s) left out, apply again`
      : null;
  if (!h) return skipped;
  const r = h.recovery;
  if (r.state === 'recovering') return `GPU lost (${r.lastReason ?? '?'}): recovering...`;
  if (r.state === 'failed') return 'GPU recovery failed: restart the app';
  const parts: string[] = skipped ? [skipped] : [];
  if (h.failedPasses.length > 0)
    parts.push(`pass disabled: ${h.failedPasses.join(', ')} (fallback blit)`);
  if (r.count > 0 && r.lastMs !== null)
    parts.push(`GPU recovered in ${(r.lastMs / 1000).toFixed(1)} s (x${r.count})`);
  return parts.length > 0 ? parts.join('; ') : null;
}

/** Panic buttons (inspector Output section; U04 moves them to the header). */
export function PanicControl({ testId = 'failure' }: { testId?: string }) {
  const mode = useEngineEvent('hud.tick')?.engine.host.panic ?? 'off';
  return (
    <>
      <Toggle
        on={mode === 'bypass'}
        tone="danger"
        testId={`${testId}-bypass`}
        title={`Panic: plain scene, no post / user passes (${PANIC_BYPASS_LABEL}; panic.mode)`}
        onClick={toggleBypass}
      >
        bypass
      </Toggle>
      <Toggle
        on={mode === 'blackout'}
        tone="danger"
        testId={`${testId}-blackout`}
        title={`Panic: black output (${PANIC_BLACKOUT_LABEL}; panic.mode)`}
        onClick={toggleBlackout}
      >
        blackout
      </Toggle>
    </>
  );
}

/** What the output side is doing about a failure (developer panel); "ok" when nothing. */
export function FailureStatus({ testId = 'failure' }: { testId?: string }) {
  const hud = useEngineEvent('hud.tick')?.engine;
  const status = failureStatus(hud?.host, hud?.lastGood);
  return status ? (
    <span data-testid={`${testId}-status`} className="text-xs text-amber-300">
      {status}
    </span>
  ) : (
    <span className="text-vj-panel-fg-muted text-xs" data-testid={`${testId}-ok`}>
      no failures
    </span>
  );
}
