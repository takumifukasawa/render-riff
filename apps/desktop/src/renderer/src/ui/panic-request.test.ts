import { describe, expect, it } from 'vitest';
import { PANIC_REQUEST_HOLD_MS, panicRequestFor, shownPanicMode } from './panic-request';

describe('panic requests (V02: latching panics send an absolute state)', () => {
  it('a press asks for its mode, or for off when that mode is the one shown', () => {
    expect(panicRequestFor('off', 'blackout')).toBe('blackout');
    expect(panicRequestFor('blackout', 'blackout')).toBe('off');
    expect(panicRequestFor('bypass', 'blackout')).toBe('blackout');
    expect(panicRequestFor('blackout', 'bypass')).toBe('bypass');
  });

  it('shows the request until the HUD has had time to report it, then the engine state', () => {
    const req = { mode: 'blackout' as const, at: 1000 };
    // the HUD (250 ms + IPC) still says off: the button shows the request at once
    expect(shownPanicMode('off', req, 1000)).toBe('blackout');
    expect(shownPanicMode('off', req, 1000 + PANIC_REQUEST_HOLD_MS - 1)).toBe('blackout');
    // after the hold the engine is the truth again (e.g. MIDI changed it meanwhile)
    expect(shownPanicMode('off', req, 1000 + PANIC_REQUEST_HOLD_MS)).toBe('off');
    expect(shownPanicMode('bypass', null, 0)).toBe('bypass');
  });

  it('two quick clicks while the HUD lags: on, then off (not on, on)', () => {
    const first = panicRequestFor(shownPanicMode('off', null, 0), 'blackout');
    expect(first).toBe('blackout');
    const second = panicRequestFor(shownPanicMode('off', { mode: first, at: 0 }, 80), 'blackout');
    expect(second).toBe('off');
  });
});
