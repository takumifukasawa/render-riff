// Failure-mode HUD (T410, decision 0011 #15): the panic action (bypass / blackout, same as the
// keys and the MIDI param `panic.mode`; the buttons are the header's since U06) and a short status
// line for what the output side is doing about a failure: GPU device recovery, a post pass that
// was disabled (fallback blit) (developer panel since U03).
import { useSyncExternalStore } from 'react';
import { PANIC_DESCRIPTIONS, PANIC_NAMES } from '../../../shared/panic-keys';
import { enumArgSchema, objectArgSchema } from '../commands/args-schema';
import { useCommand } from '../commands/window-commands';
import { getEngineClient, latestEvent, useEngineEvent } from '../host/engine-client';
import type { PanicMode } from '../host/panic';
import type { EngineHud } from '../host/protocol';
import type { HostStats } from '../host/render-host';
import { panicRequestFor, shownPanicMode, type PanicRequest } from './panic-request';

// V02: this window's last panic request (ui/panic-request.ts), shown until the HUD catches up
let request: PanicRequest | null = null;
const requestListeners = new Set<() => void>();
const subscribeRequest = (cb: () => void) => {
  requestListeners.add(cb);
  return () => void requestListeners.delete(cb);
};
const enginePanic = (): PanicMode => latestEvent('hud.tick')?.engine.host.panic ?? 'off';

/** Press of a latching panic: send the absolute mode it asks for, computed from what is shown. */
function pressPanic(m: Exclude<PanicMode, 'off'>): void {
  const now = performance.now();
  const mode = panicRequestFor(shownPanicMode(enginePanic(), request, now), m);
  request = { mode, at: now };
  for (const cb of [...requestListeners]) cb();
  getEngineClient().send({ type: 'panic.set', mode });
}
/** K401: `panic.set <off|safe|blackout>` (palette): the absolute mode, as the latching keys send. */
const PANIC_WORDS = { off: 'off', safe: 'bypass', blackout: 'blackout' } as const;
function setPanicMode(args: unknown): void {
  const mode =
    PANIC_WORDS[(args as { word?: keyof typeof PANIC_WORDS } | undefined)?.word ?? 'off'];
  request = { mode, at: performance.now() };
  for (const cb of [...requestListeners]) cb();
  getEngineClient().send({ type: 'panic.set', mode });
}
const pressBypass = () => pressPanic('bypass');
const pressBlackout = () => pressPanic('blackout');

/**
 * The panic commands `panic.bypass` / `panic.blackout` (Cmd/Ctrl+Shift+P / K and Cmd/Ctrl+(Shift+).
 * in commands/keymap.ts: they work wherever the focus is, editor included; the header buttons run
 * the same commands). Latching (decision 0013 addendum): each press sends an absolute mode, and a
 * held key does not repeat (commands/window-commands.ts).
 */
export function usePanicKeys(): void {
  useCommand(
    'panic.set',
    'Panic: set mode (off / safe / blackout)',
    setPanicMode,
    (args) => (args as { word?: unknown } | undefined)?.word !== undefined,
    {
      args: { schema: objectArgSchema('word', enumArgSchema(Object.keys(PANIC_WORDS))) },
      effects: ['output'],
    },
  );
  // U08: the UI names (Safe / Blackout); the command ids stay
  useCommand(
    'panic.bypass',
    `Panic: ${PANIC_NAMES.bypass} (${PANIC_DESCRIPTIONS.bypass})`,
    pressBypass,
    undefined,
    { effects: ['output'] },
  );
  useCommand(
    'panic.blackout',
    `Panic: ${PANIC_NAMES.blackout} (${PANIC_DESCRIPTIONS.blackout})`,
    pressBlackout,
    undefined,
    { effects: ['output'] },
  );
}

const shownNow = (): PanicMode => shownPanicMode(enginePanic(), request, performance.now());

/** The panic mode to show: this window's fresh request, else the engine's (HUD tick). */
export function usePanicMode(): PanicMode {
  // re-rendered by every HUD tick (4 Hz), so an expired request gives way without a timer
  useEngineEvent('hud.tick');
  return useSyncExternalStore(subscribeRequest, shownNow);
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
  // an optional pass (one of `post/`) is only left out; for any other the fallback blit stands in
  const disabled = h.failedPasses.filter((p) => !h.skippedPasses.includes(p));
  if (disabled.length > 0) parts.push(`pass disabled: ${disabled.join(', ')} (fallback blit)`);
  if (h.skippedPasses.length > 0)
    parts.push(`post pass failed: ${h.skippedPasses.join(', ')} (skipped, the others run)`);
  if (r.count > 0 && r.lastMs !== null)
    parts.push(`GPU recovered in ${(r.lastMs / 1000).toFixed(1)} s (x${r.count})`);
  return parts.length > 0 ? parts.join('; ') : null;
}

/** What the output side is doing about a failure (developer panel); "ok" when nothing. */
export function FailureStatus({ testId = 'failure' }: { testId?: string }) {
  const hud = useEngineEvent('hud.tick')?.engine;
  const status = failureStatus(hud?.host, hud?.lastGood);
  return status ? (
    <span data-testid={`${testId}-status`} className="text-vj-state-warn-fg text-xs">
      {status}
    </span>
  ) : (
    <span className="text-vj-panel-fg-muted text-xs" data-testid={`${testId}-ok`}>
      no failures
    </span>
  );
}
