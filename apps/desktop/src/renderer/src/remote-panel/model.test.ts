import { describe, expect, it } from 'vitest';
import { emptyCaptureStats, type CaptureState } from '../../../shared/capture';
import type { RemoteStateEvent } from '../host/protocol';
import {
  initialRemoteLink,
  nextRemoteLink,
  REMOTE_LOST_WINDOW_MS,
  remoteAlertChip,
  remoteClosedReason,
  remoteLatencyMs,
  remoteRows,
  type RemoteLinkMemory,
} from './model';

const state = (p: Partial<RemoteStateEvent> = {}): RemoteStateEvent => ({
  open: false,
  rev: 0,
  inputs: 0,
  dropped: 0,
  stale: 0,
  limited: 0,
  limitedOpen: 0,
  unsent: 0,
  problems: [],
  presets: [],
  lastInput: null,
  ...p,
});

/** Runs the steps [open, capture, now] through the reducer; the last memory. */
const run = (steps: [boolean, CaptureState | null, number][]): RemoteLinkMemory =>
  steps.reduce(
    (m, [open, capture, now]) => nextRemoteLink(m, { open, capture, now }),
    initialRemoteLink(),
  );

describe('nextRemoteLink: lost while open (F5-7)', () => {
  it('the link drops while open (either order of the two reports): lost until the link is back', () => {
    const dropFirst = run([
      [true, 'connected', 0],
      [true, 'reconnecting', 10],
      [false, 'reconnecting', 20],
    ]);
    expect(dropFirst.lost).toBe(true);
    const closeFirst = run([
      [true, 'connected', 0],
      [false, 'connected', 10],
      [false, 'reconnecting', 30],
    ]);
    expect(closeFirst.lost).toBe(true);
    expect(nextRemoteLink(closeFirst, { open: false, capture: 'connected', now: 5000 }).lost).toBe(
      false,
    );
  });

  it('the phone closed the remote (link stays): not lost, also when the link drops much later', () => {
    const m = run([
      [true, 'connected', 0],
      [false, 'connected', 10],
      [false, 'reconnecting', 10 + REMOTE_LOST_WINDOW_MS + 1],
    ]);
    expect(m.lost).toBe(false);
  });

  it('a deliberate disconnect (idle) or a reopen clears it', () => {
    const lost = run([
      [true, 'connected', 0],
      [false, 'reconnecting', 10],
    ]);
    expect(lost.lost).toBe(true);
    expect(nextRemoteLink(lost, { open: false, capture: 'idle', now: 20 }).lost).toBe(false);
    expect(nextRemoteLink(lost, { open: true, capture: 'reconnecting', now: 20 }).lost).toBe(false);
  });

  it('returns the same object when nothing changed (React state)', () => {
    const m = run([[false, 'connected', 0]]);
    expect(nextRemoteLink(m, { open: false, capture: 'connected', now: 9 })).toBe(m);
  });
});

describe('remoteAlertChip (decision 0042 §2)', () => {
  it('nothing wrong: no chip', () => {
    expect(remoteAlertChip(null, false)).toBeNull();
    expect(remoteAlertChip(state({ open: true, limited: 5 }), false)).toBeNull();
  });
  it('layout errors first, then lost, then limited', () => {
    expect(remoteAlertChip(state({ open: true, problems: ['a', 'b'] }), true)).toEqual({
      text: 'Remote: layout errors',
      tone: 'error',
      detail: 'a (+1)',
    });
    expect(remoteAlertChip(state(), true)?.text).toBe('Remote: disconnected');
    expect(remoteAlertChip(state({ open: true, limitedOpen: 3 }), false)).toMatchObject({
      text: 'Remote: inputs limited',
      tone: 'warn',
    });
    expect(remoteAlertChip(state({ open: false, limitedOpen: 3 }), false)).toBeNull();
  });
});

describe('remote panel rows', () => {
  it('latency: run time minus the touch on the Mac clock', () => {
    expect(remoteLatencyMs({ at: 10_050, t: 10_030, what: 'x' }, 10)).toBe(30);
    expect(remoteLatencyMs({ at: 1, t: 1, what: 'x' }, null)).toBeNull();
    expect(remoteLatencyMs(null, 0)).toBeNull();
  });

  it('closed: says why (Stage 3 first, then the iPhone link, then USB)', () => {
    const usb = { state: 'connected' as const, link: 'usb' as const };
    expect(remoteClosedReason(usb, false)).toBe('closed: open Stage 3');
    expect(remoteClosedReason(null, true)).toBe('closed: no iPhone');
    expect(remoteClosedReason({ state: 'connected', link: 'wifi' }, true)).toBe('closed: USB only');
    expect(remoteClosedReason(usb, true)).toBe('closed');
  });

  it('always the same rows (no layout shift); values from the state', () => {
    const capture = {
      state: 'connected' as const,
      link: 'usb' as const,
      stats: { ...emptyCaptureStats(), clockOffsetMs: 100 },
    };
    const keys = (s: RemoteStateEvent | null) => remoteRows(s, capture, true).map((r) => r.key);
    expect(keys(null)).toEqual(keys(state({ open: true })));
    const rows = remoteRows(
      state({
        open: true,
        rev: 3,
        inputs: 4,
        dropped: 1,
        limited: 2,
        lastInput: { at: 5_000, t: 4_920, what: 'fx.gain' },
      }),
      capture,
      true,
    );
    const v = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    expect(v['connection']).toBe('open · rev 3');
    expect(v['last-input']).toMatch(/^fx\.gain · \d\d:\d\d:\d\d$/);
    expect(v['latency']).toBe('180 ms');
    expect([v['inputs'], v['dropped'], v['stale'], v['limited']]).toEqual(['4', '1', '0', '2']);
    expect(rows.find((r) => r.key === 'stale')!.muted).toBe(true);
  });
});
