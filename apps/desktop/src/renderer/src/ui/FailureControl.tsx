// Failure-mode HUD (T410, decision 0011 #15): the panic action (bypass / blackout, same as the
// keys and the MIDI param `panic.mode`) and a short status line for what the output side is
// doing about a failure: GPU device recovery, a post pass that was disabled (fallback blit).
import { PANIC_BLACKOUT_LABEL, PANIC_BYPASS_LABEL } from '../../../shared/panic-keys';
import { useCommand } from '../commands/window-commands';
import { getEngineClient, useEngineEvent } from '../host/engine-client';
import type { EngineHud } from '../host/protocol';
import type { HostStats } from '../host/render-host';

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

export function FailureControl({ testId = 'failure' }: { testId?: string }) {
  const hud = useEngineEvent('hud.tick')?.engine;
  const host = hud?.host;
  const status = failureStatus(host, hud?.lastGood);
  const mode = host?.panic ?? 'off';
  const send = (m: 'bypass' | 'blackout') =>
    getEngineClient().send({ type: 'panic.toggle', mode: m });
  const btn = (on: boolean) =>
    `rounded px-1 ${on ? 'bg-red-600 text-white' : 'bg-neutral-700 text-neutral-300'}`;
  return (
    <div className="flex items-center gap-1" data-testid={testId}>
      <button
        type="button"
        data-testid={`${testId}-bypass`}
        aria-pressed={mode === 'bypass'}
        title={`Panic: plain scene, no post / user passes (${PANIC_BYPASS_LABEL}; panic.mode)`}
        onClick={() => send('bypass')}
        className={btn(mode === 'bypass')}
      >
        bypass
      </button>
      <button
        type="button"
        data-testid={`${testId}-blackout`}
        aria-pressed={mode === 'blackout'}
        title={`Panic: black output (${PANIC_BLACKOUT_LABEL}; panic.mode)`}
        onClick={() => send('blackout')}
        className={btn(mode === 'blackout')}
      >
        blackout
      </button>
      {status && (
        <span data-testid={`${testId}-status`} className="text-amber-400">
          {status}
        </span>
      )}
    </div>
  );
}
